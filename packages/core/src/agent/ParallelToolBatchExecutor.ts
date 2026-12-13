import type { AgentToolCatalog } from "./AgentToolCatalog.js";
import { ToolInvocation } from "../tool-runtime/ToolInvocation.js";
import type { CoBunConfig } from "@cobun-oven/config";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import {
  assertPermissionCurrent,
  type PermissionEngine,
  type PermissionDecision,
} from "@cobun-oven/permissions";
import type { SessionManager } from "@cobun-oven/session";
import {
  contractFailure,
  isParallelTool,
  type ToolRegistry,
  type ToolResult,
} from "@cobun-oven/tools";
import { redactSecrets } from "@cobun-oven/shared";
import picocolors from "picocolors";
import { eventBus } from "../events/EventBus.js";
import type { UserInteraction } from "./AgentInteraction.js";
import { hasApplicableToolHook, type LifecycleHookContext } from "./LifecycleHooks.js";
import { MAX_PARALLEL_TOOL_CALLS } from "../tool-runtime/ToolScheduler.js";

export interface ParallelToolBatchOptions {
  toolCalls: CoBunToolCall[];
  protocolErrors: ReadonlyMap<string, string>;
  finalResponseLocked: boolean;
  abortSignal?: AbortSignal;
  registry: ToolRegistry;
  catalog?: AgentToolCatalog;
  permissionEngine: Pick<PermissionEngine, "evaluate">;
  hooks: CoBunConfig["hooks"];
  sessionId: string;
  attempt: number;
  stepRunner: {
    run(
      call: CoBunToolCall,
      signal: AbortSignal | undefined,
      invocation: ToolInvocation,
      beforeExecute: () => void,
    ): Promise<ToolResult>;
  };
  interaction: UserInteraction;
  sessionManager: Pick<SessionManager, "logEvent">;
  sessionCostLabel: string;
  onDispatch(call: CoBunToolCall): void;
  onResult: (
    call: CoBunToolCall,
    result: ToolResult,
    startedAt: string,
    callIndex: number,
  ) => void;
}

export interface ParallelToolBatchResult {
  interrupted: boolean;
}

/**
 * Execute an entirely safe read batch concurrently.
 *
 * This path is deliberately all-or-nothing. Mixed or ambiguous batches fall
 * back to AgentLoop's established serial transaction.
 */
export async function executeParallelToolBatch(
  options: ParallelToolBatchOptions,
): Promise<ParallelToolBatchResult | undefined> {
  if (options.abortSignal?.aborted) return { interrupted: true };
  if (
    options.toolCalls.length < 2
    || options.finalResponseLocked
  ) {
    return undefined;
  }

  const prepared: Array<{
    call: CoBunToolCall;
    invocation: ToolInvocation;
    decision: PermissionDecision;
  }> = [];
  for (const call of options.toolCalls) {
    if (options.protocolErrors.has(call.id)) return undefined;
    const tool = options.catalog
      ? options.catalog.get(call.name)
      : options.registry.get(call.name);
    if (!tool || !isParallelTool(tool)) {
      return undefined;
    }
    const checked = options.catalog?.prepare(call)
      ?? ToolInvocation.prepare(call, tool, options.registry);
    if (!checked.success) return undefined;
    const { invocation } = checked;
    const decision = options.permissionEngine.evaluate(
      call.name,
      invocation.input,
      tool.risk,
    );
    if (decision.action !== "allow" || decision.risk !== "read") {
      return undefined;
    }
    const baseContext: LifecycleHookContext = {
      sessionId: options.sessionId,
      attempt: options.attempt,
      toolName: call.name,
    };
    if (hasApplicableToolHook(options.hooks, baseContext)) return undefined;
    prepared.push({
      call,
      invocation,
      decision,
    });
  }

  let next = 0;
  let stopDispatch = false;
  let failed = 0;

  async function runLane(): Promise<void> {
    try {
      while (next < prepared.length && !stopDispatch && !options.abortSignal?.aborted) {
        const callIndex = next++;
        const { call, invocation, decision } = prepared[callIndex];
        const startedAt = new Date().toISOString();
        options.onDispatch(call);
        options.interaction.showText(
          `\n  ${picocolors.cyan("✦")} ${picocolors.bold(picocolors.white(call.name))} ${
            picocolors.gray(summarizeToolArguments(call, invocation.input))
          }`,
        );
        eventBus.emitEvent("tool_proposal", {
          toolCallId: call.id,
          toolName: call.name,
          arguments: invocation.input,
        });
        eventBus.emitEvent("tool_approval", {
          toolCallId: call.id,
          approved: true,
          reason: "Auto-approved by policy for a parallel read batch",
        });
        const result = options.abortSignal?.aborted
          ? contractFailure("cancelled", "Tool execution was cancelled before it started.", false, {
            executionStarted: false,
            executionSettled: true,
          })
          : await options.stepRunner.run(call, options.abortSignal, invocation, () => {
            assertPermissionCurrent(
              decision,
              options.permissionEngine.evaluate(call.name, invocation.input, invocation.tool.risk),
            );
          });
        // A timeout can return before the tool releases its execution slot.
        if (result.failure?.details?.executionSettled === false) stopDispatch = true;
        if (!result.ok) failed++;
        options.onResult(call, result, startedAt, callIndex);
      }
    } catch (error) {
      stopDispatch = true;
      throw error;
    }
  }

  options.interaction.progress?.start(
    `Executing ${prepared.length} independent read tools... | Cost: ${options.sessionCostLabel}`,
  );
  try {
    const lanes = Math.min(prepared.length, MAX_PARALLEL_TOOL_CALLS);
    const settled = await Promise.allSettled(Array.from({ length: lanes }, () => runLane()));
    for (const result of settled) if (result.status === "rejected") throw result.reason;
  } finally {
    options.interaction.progress?.stop();
  }
  const dispatched = prepared.slice(0, next);
  const interrupted = Boolean(options.abortSignal?.aborted);
  options.sessionManager.logEvent(
    interrupted || stopDispatch
      ? "parallel_tool_batch_interrupted"
      : "parallel_tool_batch_completed",
    {
      toolNames: dispatched.map(item => item.call.name),
      toolCallIds: dispatched.map(item => item.call.id),
      count: dispatched.length,
      requestedCount: prepared.length,
      failedCount: failed,
    },
  );
  return { interrupted };
}

export function summarizeToolArguments(
  toolCall: CoBunToolCall,
  normalized?: unknown,
  options?: { approval: boolean },
): string {
  let summary = toolCall.arguments;
  try {
    if (normalized !== undefined) summary = JSON.stringify(normalized) ?? summary;
    const parsed = (normalized ?? JSON.parse(toolCall.arguments)) as Record<string, unknown>;
    const pathValue = firstString(
      parsed.path,
      parsed.TargetFile,
      parsed.filePath,
      parsed.file,
      parsed.AbsolutePath,
    ) ?? "";
    if (
      options?.approval && (toolCall.name === "bash" || toolCall.name === "run_tests")
      && typeof parsed.command === "string"
    )
      return redactSecrets(parsed.command).replace(
        /[\u0000-\u001f\u007f-\u009f]/g,
        ch => JSON.stringify(ch).slice(1, -1),
      );
    if (toolCall.name === "grep") {
      const query = firstString(parsed.pattern, parsed.query, parsed.Query) ?? "";
      const searchPath = firstString(parsed.path, parsed.SearchPath) ?? "";
      summary = `"${query}" in ${searchPath}`;
    } else if (toolCall.name === "glob") {
      const pattern = firstString(parsed.pattern, parsed.Pattern) ?? "";
      const directory = firstString(parsed.path, parsed.DirectoryPath) ?? "";
      summary = `"${pattern}" in ${directory}`;
    } else {
      summary = pathValue
        || firstString(
          parsed.command,
          parsed.CommandLine,
          parsed.query,
          parsed.pattern,
        )
        || summary;
    }
  } catch {
    // The serial path reports malformed JSON with its established detail.
  }
  const redacted = redactSecrets(summary).replace(
    /[\u0000-\u001f\u007f-\u009f]/g,
    " ",
  );
  return redacted.length > 80 ? `${redacted.slice(0, 77)}...` : redacted;
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string");
}
