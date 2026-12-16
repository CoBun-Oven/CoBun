import type {
  ToolBinding,
  ToolInvocation,
  ToolPreparation,
} from "../../tool-runtime/ToolInvocation.js";
import type { createInterruptedToolReplayGuard } from "../InterruptedToolReplay.js";
import { formatToolInputValidationError } from "../AgentRunOutcome.js";
import { isFullAccessEnabled, type CoBunConfig } from "@cobun-oven/config";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import {
  assertPermissionCurrent,
  type PermissionEngine,
  type PermissionDecision,
} from "@cobun-oven/permissions";
import { requestAgentToolApproval } from "../AgentToolApproval.js";
import { eventBus } from "../../events/EventBus.js";
import path from "path";
import { editScopeDenial } from "../orchestration/AgentOwnership.js";
import { editTargetPaths, isFileMutationTool, toolTargetPath } from "../AgentAudit.js";
import type { AgentLoopOptions } from "../AgentSessionBootstrap.js";
import { hasApplicableToolHook, selectLifecycleHooks } from "../LifecycleHooks.js";
import { summarizeToolArguments } from "../ParallelToolBatchExecutor.js";
import type { AgentTurnContext, VerificationPorts } from "./AgentRunPorts.js";

export interface AdmissionContext
  extends AgentTurnContext, Pick<VerificationPorts, "runLifecycleHooks">
{
  options: Pick<AgentLoopOptions, "stageOutputs" | "agent" | "nonInteractive">;
  permissionEngine: Pick<PermissionEngine, "evaluate">;
  approvedToolScopes: Map<string, ToolBinding>;
  hooks: CoBunConfig["hooks"];
  replayGuard: ReturnType<typeof createInterruptedToolReplayGuard>;
}

export interface ApprovedTool {
  kind: "allowed";
  invocation: ToolInvocation;
  revalidate(): void;
  assertAuthorized(): void;
  decision: PermissionDecision;
  evalArgsRecord: Record<string, unknown>;
  rawArgs: Record<string, unknown>;
}

function getReusableApprovalScope(
  toolName: string,
  risk?: string,
): string | null {
  if (
    (toolName === "web_search" || toolName === "web_fetch")
    && risk === "network"
  ) {
    return toolName;
  }
  return null;
}

/** Revalidate every edited proposal before committing approval or admitting side effects. */
export async function authorizeSerialTool(
  host: AdmissionContext,
  tc: CoBunToolCall,
  parsed: ToolPreparation,
  signal: AbortSignal | undefined,
  awaitingApproval: (hookStarting: boolean) => void,
): Promise<
  | { kind: "invalid"; reason: string }
  | { kind: "denied"; decision: PermissionDecision; reason: string }
  | ApprovedTool
> {
  let approvedEdit = false;
  for (;;) {
    signal?.throwIfAborted();
    if (!parsed.success)
      return {
        kind: "invalid",
        reason: parsed.validationError
          ? formatToolInputValidationError(parsed.validationError)
          : parsed.reason,
      };
    const { invocation, raw: preflightArgs } = parsed;
    const registeredTool = invocation.tool;
    const evalArgs = invocation.input;
    const evalArgsRecord = toUnknownRecord(evalArgs);
    const filePath = toolTargetPath(evalArgsRecord);
    eventBus.emitEvent("tool_proposal", {
      toolCallId: tc.id,
      toolName: tc.name,
      arguments: invocation.input,
    });

    signal?.throwIfAborted();
    const evaluate = (): PermissionDecision => {
      const decision = host.permissionEngine.evaluate(
        tc.name,
        evalArgs,
        registeredTool.risk,
      );

      if (
        isFileMutationTool(tc.name)
        || (tc.name === "generate_video" || tc.name === "generate_image")
      ) {
        const candidatePaths =
          (tc.name === "generate_video" || tc.name === "generate_image") && filePath
            ? [filePath]
            : editTargetPaths(tc.name, evalArgsRecord);
        const reason = editScopeDenial(
          host.cwd,
          candidatePaths,
          host.options.stageOutputs,
          host.options.agent?.writeScopes,
        );
        if (reason) return { action: "deny", risk: "write", reason };
        if (candidatePaths.length > 0 && !isFullAccessEnabled(host.config)) {
          const blockedReadOnly = candidatePaths
            .map((p) => path.relative(host.cwd, path.resolve(host.cwd, p)).replace(/\\/g, "/"))
            .find((relPath) => host.state.relevantFiles.find((f) => f.path === relPath)?.readOnly);
          if (blockedReadOnly) {
            return {
              action: "deny",
              reason:
                `File "${blockedReadOnly}" is marked as READ-ONLY reference and cannot be modified.`,
              risk: "write",
            };
          }
        }
      }

      return decision;
    };
    const initial = evaluate();
    let decision = initial;
    const permissionContext = {
      sessionId: host.state.sessionId,
      attempt: host.state.attemptCount,
      toolName: tc.name,
      filePath,
      status: decision.risk,
    };
    const hooks = host.hooks;
    const permissionHookApplies = decision.action === "ask"
      && selectLifecycleHooks(hooks, "permissionRequest", permissionContext).length > 0;
    const reusableApprovalScope = permissionHookApplies
      ? null
      : getReusableApprovalScope(tc.name, initial.risk);
    const prior = reusableApprovalScope && host.approvedToolScopes.get(reusableApprovalScope);
    const reusedApproval = decision.action === "ask" && prior && prior.tool === registeredTool
      && prior.matches();
    if (reusedApproval) {
      decision = {
        action: "allow",
        reason: `Previously approved "${tc.name}" for this task.`,
        risk: initial.risk,
      };
    }
    let remember = false;
    const replayConflict = host.replayGuard.check(
      registeredTool,
      preflightArgs,
      evalArgs,
      () => permissionHookApplies || hasApplicableToolHook(hooks, permissionContext),
    );
    if (replayConflict) {
      return { kind: "invalid", reason: replayConflict };
    }

    if (decision.action === "ask") {
      awaitingApproval(false);
      const permissionHooks = await host.runLifecycleHooks(
        "permissionRequest",
        permissionContext,
        () => awaitingApproval(true),
      );
      signal?.throwIfAborted();
      if (!permissionHooks.ok) {
        decision = {
          action: "deny",
          reason: permissionHooks.output
            || `A blocking permission hook rejected ${tc.name}.`,
          risk: decision.risk,
        };
      }
    }

    if (decision.action === "deny") {
      host.interaction.showText(`✖ Blocked: ${decision.reason}`);
      return { kind: "denied", decision, reason: `Blocked by safety policy: ${decision.reason}` };
    }

    if (decision.action === "ask") {
      const answer = approvedEdit
        ? { approved: true }
        : await requestAgentToolApproval({
          call: tc,
          tool: registeredTool,
          invocation,
          reason: decision.reason,
          preview: summarizeToolArguments(tc, evalArgs, { approval: true }),
          reusable: reusableApprovalScope !== null,
          nonInteractive: host.options.nonInteractive,
          agent: host.options.agent,
          signal,
          interaction: host.interaction,
        });
      signal?.throwIfAborted();
      if (answer.edited) {
        tc.arguments = answer.edited.arguments;
        parsed = answer.edited.prepared;
        host.sessionManager.saveHistory(host.state.history);
        host.interaction.showText("✔ Arguments updated.");
        approvedEdit = true;
        continue;
      }
      remember = answer.remember === true;
      if (!answer.approved) {
        host.interaction.showText(`✖ Rejected by user.`);
        return { kind: "denied", decision, reason: "Rejected by user" };
      } else {
        eventBus.emitEvent("tool_approval", {
          toolCallId: tc.id,
          approved: true,
          reason: "Approved by user",
        });
      }
    } else {
      eventBus.emitEvent("tool_approval", {
        toolCallId: tc.id,
        approved: true,
        reason: reusedApproval
          ? "Approved by earlier user confirmation"
          : "Auto-approved by policy",
      });
    }

    return {
      kind: "allowed",
      invocation,
      revalidate() {
        if (!invocation.matches(tc)) throw Error("Tool or proposal changed during admission.");
        assertPermissionCurrent(initial, evaluate());
      },
      assertAuthorized() {
        assertPermissionCurrent(initial, evaluate());
        if (remember && reusableApprovalScope && invocation.binding.matches())
          host.approvedToolScopes.set(reusableApprovalScope, invocation.binding);
      },
      decision,
      evalArgsRecord,
      rawArgs: toUnknownRecord(preflightArgs),
    };
  }
}

function toUnknownRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
