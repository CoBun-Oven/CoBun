import { randomUUID } from "crypto";
import { isFullAccessEnabled, type CoBunConfig } from "@cobun-oven/config";
import { assertPermissionCurrent, type PermissionEngine } from "@cobun-oven/permissions";
import {
  guardProcessPolicy,
  buildToolProcessSandboxPolicy,
  buildToolChildEnvironment,
  type BackgroundTaskService,
} from "@cobun-oven/tools";
import { redactSecrets } from "@cobun-oven/shared";
import { eventBus } from "../events/EventBus.js";
import { waitForAgentAnswer, type UserInteraction } from "./AgentInteraction.js";

/** Only an observed test failure may trigger automatic integration repair. */
export class ProjectCheckFailed extends Error {}

export interface ProjectCommand {
  command: string;
  invocation?: { file: string; args: string[] };
}

export type ProjectCommandRunner = (
  request: ProjectCommand,
) => Promise<{ stdout: string; stderr: string }>;

export interface ProjectCommandContext {
  cwd: string;
  sessionId: string;
  config: CoBunConfig;
  permissions: PermissionEngine;
  interaction: Pick<UserInteraction, "askApproval">;
  runtime: BackgroundTaskService;
  signal?: AbortSignal;
  beforeExecute?(): void;
}

/** Project-owned code uses the same policy, process owner and cancellation boundary as tools. */
export async function executeProjectCommand(
  context: ProjectCommandContext,
  request: ProjectCommand,
): Promise<{ stdout: string; stderr: string }> {
  const { config, signal, sessionId, runtime } = context;
  signal?.throwIfAborted();
  const { command: original, invocation } = structuredClone(request);
  const checkTrust = () => {
    if (!config.tools.bash.enabled) {
      throw new Error("Project commands are disabled by the bash tool policy.");
    }
    if (!isFullAccessEnabled(config) && !config.security.trustProjectExecutables) {
      throw new Error(
        "Project executable trust is required before running project commands.",
      );
    }
  };
  checkTrust();
  const toolCallId = `project_${randomUUID()}`;
  const command = redactSecrets(original);
  eventBus.emitEvent("tool_proposal", {
    toolCallId,
    toolName: "project_command",
    arguments: { command },
    explanation: "Run project-owned verification or formatting code.",
  });
  const decision = context.permissions.evaluate(
    "bash",
    { command: original },
    "execute",
  );
  const approved = decision.action === "allow"
    || (decision.action === "ask"
      && (await waitForAgentAnswer(
        signal,
        () => context.interaction.askApproval(decision.reason, command, signal),
      )));
  eventBus.emitEvent("tool_approval", {
    toolCallId,
    approved,
    reason: decision.reason,
  });
  try {
    signal?.throwIfAborted();
    if (!approved)
      throw new Error(`Project command was not approved: ${decision.reason}`);
    context.beforeExecute?.();
    const beforeSpawn = () => {
      signal?.throwIfAborted();
      checkTrust();
      assertPermissionCurrent(
        decision,
        context.permissions.evaluate("bash", { command: original }, "execute"),
      );
    };
    beforeSpawn();
    let task = await runtime.startCommand({
      signal,
      beforeSpawn: guardProcessPolicy(context, beforeSpawn),
      command: original,
      invocation,
      notifyOnCompletion: false,
      cwd: context.cwd,
      sessionId,
      timeoutMs: config.tools.bash.timeoutMs,
      environment: buildToolChildEnvironment(context),
      sandbox: buildToolProcessSandboxPolicy(context),
    });
    try {
      while (task.status === "running") {
        signal?.throwIfAborted();
        [task] = await runtime.getTasks(
          sessionId,
          { taskIds: [task.id], waitMs: 1_000 },
          signal,
        );
      }
      signal?.throwIfAborted();
    } finally {
      if (task.status === "running") await runtime.killTask(sessionId, task.id);
    }
    if (task.status !== "completed" || task.exitCode !== 0) {
      throw Object.assign(
        task.status === "failed" && task.exitCode === 1
          ? new ProjectCheckFailed("Project command failed (exit 1).")
          : new Error(`Project command ${task.status} (exit ${task.exitCode}).`),
        {
          stdout: task.stdout,
          stderr: task.stderr,
        },
      );
    }
    eventBus.emitEvent("tool_result", {
      toolCallId,
      toolName: "project_command",
      result: { ok: true },
    });
    return { stdout: task.stdout, stderr: task.stderr };
  } catch (error: unknown) {
    eventBus.emitEvent("tool_result", {
      toolCallId,
      toolName: "project_command",
      error: redactSecrets(
        error instanceof Error ? error.message : String(error),
      ),
    });
    throw error;
  }
}
