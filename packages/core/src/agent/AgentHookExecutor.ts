import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  assertExtensionIntegrity,
  type LifecycleHookCommand,
  type CoBunConfig,
} from "@cobun-oven/config";
import { assertPermissionCurrent, type PermissionEngine } from "@cobun-oven/permissions";
import { sandboxInvocation } from "@cobun-oven/sandbox";
import {
  guardProcessPolicy,
  buildToolProcessSandboxPolicy,
  resolveCommandShellInvocation,
} from "@cobun-oven/tools";
import { buildSanitizedChildEnvironment, redactSecrets } from "@cobun-oven/shared";
import { eventBus } from "../events/EventBus.js";
import { waitForAgentAnswer, type UserInteraction } from "./AgentInteraction.js";
import { resolveLifecycleHookSandboxMode } from "./LifecycleHooks.js";
import { executeManagedHookProcess } from "./ManagedHookProcess.js";
import { safeHookOutput, hookErrorOutput } from "./AgentTextTransforms.js";

export interface AgentHookExecutionContext {
  cwd: string;
  config: CoBunConfig;
  sessionId: string;
  permissionEngine: Pick<PermissionEngine, "evaluate">;
  interaction: Pick<UserInteraction, "askApproval">;
  signal?: AbortSignal;
  beforeExecute?(): void;
  buildChildEnvironment(extra: Record<string, string>): NodeJS.ProcessEnv;
}

const HookStructuredOutputSchema = z
  .object({
    decision: z.enum(["allow", "block"]).optional(),
    reason: z.string().max(4_000).optional(),
    additionalContext: z.string().max(8_000).optional(),
  })
  .passthrough();

export interface AgentHookExecutionOutput {
  ok: boolean;
  output: string;
  exitCode?: number;
  decision?: "allow" | "block";
  additionalContext?: string;
}

/** Execute a lifecycle hook with explicit approval, environment and cancellation authority. */
export async function executeAgentHook(
  context: AgentHookExecutionContext,
  hookCommand: string,
  environment: Record<string, string>,
  timeoutMs: number,
  abortable = true,
  extension?: LifecycleHookCommand["extension"],
): Promise<AgentHookExecutionOutput> {
  const signal = abortable ? context.signal : undefined;
  signal?.throwIfAborted();
  if (hookCommand.includes("{file}")) {
    return {
      ok: false,
      output:
        'Unsafe hook placeholder "{file}" is no longer supported. Read the COBUN_FILE environment variable instead.',
    };
  }

  const toolCallId = `hook_${randomUUID()}`;
  eventBus.emitEvent("tool_proposal", {
    toolCallId,
    toolName: "hook",
    arguments: {
      event: environment.COBUN_HOOK_EVENT || "legacy",
      filePath: environment.COBUN_FILE,
      ...(extension ? { extensionId: extension.id } : {}),
    },
    explanation: "Run a configured CoBun lifecycle hook.",
  });
  const decision = context.permissionEngine.evaluate(
    "bash",
    { command: hookCommand },
    "execute",
  );
  if (decision.action === "deny") {
    eventBus.emitEvent("tool_approval", {
      toolCallId,
      approved: false,
      reason: decision.reason,
    });
    eventBus.emitEvent("tool_result", {
      toolCallId,
      toolName: "hook",
      error: decision.reason,
    });
    return { ok: false, output: decision.reason };
  }
  if (decision.action === "ask") {
    const approved = await waitForAgentAnswer(
      signal,
      () => context.interaction.askApproval(decision.reason, redactSecrets(hookCommand), signal),
    );
    eventBus.emitEvent("tool_approval", {
      toolCallId,
      approved,
      reason: decision.reason,
    });
    if (!approved) {
      const output = "Hook execution was not approved.";
      eventBus.emitEvent("tool_result", {
        toolCallId,
        toolName: "hook",
        error: output,
      });
      return { ok: false, output };
    }
  } else {
    eventBus.emitEvent("tool_approval", {
      toolCallId,
      approved: true,
      reason: decision.reason,
    });
  }

  signal?.throwIfAborted();
  context.beforeExecute?.();
  try {
    const beforeSpawn = () => {
      signal?.throwIfAborted();
      // A project can disable model shell access. It must not disable trusted policy hooks.
      const policy = context.config.managedPolicy;
      if (
        extension
        && (policy?.disableExtensionHooks
          || (policy?.allowedExtensions && !policy.allowedExtensions.includes(extension.id)))
      )
        throw Error("Extension hooks disabled by policy.");
      assertPermissionCurrent(
        decision,
        context.permissionEngine.evaluate("bash", { command: hookCommand }, "execute"),
      );
    };
    beforeSpawn();
    const childEnvironment = extension
      ? buildSanitizedChildEnvironment({
        mode: "minimal",
        extra: {
          ...environment,
          COBUN_EXTENSION_ID: extension.id,
          COBUN_EXTENSION_ROOT: extension.root,
          COBUN_WORKSPACE_ROOT: context.cwd,
        },
      })
      : context.buildChildEnvironment(environment);
    const shell = resolveCommandShellInvocation(hookCommand, {
      environment: childEnvironment,
    });
    const sandboxed = sandboxInvocation(shell, {
      cwd: extension?.root ?? context.cwd,
      mode: resolveLifecycleHookSandboxMode(extension, context.config),
      network: extension ? "deny" : buildToolProcessSandboxPolicy(context).network,
      environment: childEnvironment,
      trustRoots: context.config.security.windowsSandboxTrustRoots,
      ...(extension
        ? {
          readOnlyRoots: [extension.root],
          writableRoots: [],
        }
        : {}),
    });
    const { stdout, stderr } = await executeManagedHookProcess(
      {
        beforeSpawn: guardProcessPolicy(context, () => {
          beforeSpawn();
          if (extension?.integrity) assertExtensionIntegrity(extension.root, extension.integrity);
        }),
        command: hookCommand,
        invocation: sandboxed,
        sessionId: context.sessionId,
        cwd: extension?.root ?? context.cwd,
        environment: childEnvironment,
        stdin: environment.COBUN_HOOK_PAYLOAD
          ? `${environment.COBUN_HOOK_PAYLOAD}\n`
          : undefined,
        timeoutMs: Math.min(timeoutMs, context.config.tools.bash.timeoutMs),
        sandbox: { mode: "off", network: "inherit" }, // Already sandboxed above.
      },
      signal,
    );
    const trimmedStdout = stdout.trim();
    let structured: z.infer<typeof HookStructuredOutputSchema> | undefined;
    if (trimmedStdout.startsWith("{")) {
      try {
        const parsedJson: unknown = JSON.parse(trimmedStdout);
        const parsed = HookStructuredOutputSchema.safeParse(parsedJson);
        if (parsed.success) structured = parsed.data;
      } catch {
        // Non-JSON stdout falls through cleanly as plain output.
      }
    }
    if (structured?.decision === "block") {
      const reason = safeHookOutput(
        structured.reason || trimmedStdout || "Blocked by lifecycle hook.",
      );
      eventBus.emitEvent("tool_result", {
        toolCallId,
        toolName: "hook",
        error: reason,
      });
      return { ok: false, output: reason, exitCode: 2, decision: "block" };
    }
    const output = safeHookOutput(stdout + stderr);
    eventBus.emitEvent("tool_result", {
      toolCallId,
      toolName: "hook",
      result: { ok: true },
    });
    if (structured?.additionalContext?.trim()) {
      return {
        ok: true,
        output,
        additionalContext: redactSecrets(structured.additionalContext.trim()),
      };
    }
    return { ok: true, output };
  } catch (error: unknown) {
    const output = safeHookOutput(hookErrorOutput(error));
    const rawExitCode = typeof error === "object" && error !== null
      ? (error as { exitCode?: unknown }).exitCode
      : undefined;
    const exitCode = typeof rawExitCode === "number" ? rawExitCode : undefined;
    eventBus.emitEvent("tool_result", {
      toolCallId,
      toolName: "hook",
      error: output,
    });
    if (error instanceof Error && error.name === "AbortError") throw error;
    return { ok: false, output, ...(exitCode !== undefined ? { exitCode } : {}) };
  }
}
