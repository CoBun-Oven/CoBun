import type { ToolInvocation } from "../tool-runtime/ToolInvocation.js";
import { type CoBunConfig, resolveWebSearchProvider } from "@cobun-oven/config";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import { runCleanupSteps } from "@cobun-oven/shared";
import type { CoBunTool, ToolResult } from "@cobun-oven/tools";
import { DEEPSEEK_WEB_REQUEST_COST_USD } from "@cobun-oven/tools";
import { AgentLoopExecutionError } from "./AgentRunOutcome.js";
import {
  didToolAvoidExternalCharge,
  resolveExternalToolUsage,
} from "../tool-runtime/ExternalToolUsage.js";
import type { SessionUsageLedger } from "./SessionUsageLedger.js";
import type { StepRunner } from "./StepRunner.js";

/** Admit and settle paid built-in tools before returning control to hooks or another call. */
export async function runAgentToolRequest(
  runner: Pick<StepRunner, "run">,
  call: CoBunToolCall,
  options: ToolRequestPolicy & {
    admittedTool?: CoBunTool | ToolInvocation;
    beforeExecute?: () => void;
    onLateResult?: (result: ToolResult) => Promise<void>;
  },
): Promise<ToolResult> {
  return runBudgetedToolRequest(
    call.name,
    "task",
    (onSettled) =>
      runner.run(
        call,
        options.abortSignal,
        options.admittedTool,
        options.beforeExecute,
        (result, detached) => {
          if (!detached || !options.onLateResult) return onSettled(result);
          return runCleanupSteps(() => onSettled(result), () => options.onLateResult?.(result));
        },
      ),
    options,
  );
}

interface ToolRequestPolicy {
  config: CoBunConfig;
  ledger: SessionUsageLedger;
  publishCost: (cost: number) => void;
  recordUsage: (usage: NonNullable<ReturnType<typeof resolveExternalToolUsage>>) => void;
  abortSignal?: AbortSignal;
}

/** Apply the session's external-tool budget using the host's actual search provider. */
export async function runBudgetedToolRequest<Output>(
  toolName: string,
  mode: "chat" | "task",
  execute: (onSettled: (result: ToolResult<Output>) => void) => Promise<ToolResult<Output>>,
  options: ToolRequestPolicy,
): Promise<ToolResult<Output>> {
  const { config, ledger, publishCost } = options;
  options.abortSignal?.throwIfAborted();
  const paid = toolName === "web_search"
    ? resolveWebSearchProvider(config, mode) === "deepseek"
    : toolName === "web_fetch"
      && config.tools.webSearch.fetchProvider === "deepseek";
  const reserve = paid ? DEEPSEEK_WEB_REQUEST_COST_USD : 0;
  if (reserve > ledger.remainingBudget(config.budgetLimit))
    throw new AgentLoopExecutionError(
      "budget_exceeded",
      "The remaining budget cannot cover this paid tool request.",
    );
  if (reserve) {
    ledger.reserve(reserve, config.budgetLimit);
    try {
      publishCost(0);
    } catch (error) {
      ledger.release(reserve);
      throw error;
    }
  }
  let settled = false;
  let releaseUncertainty: (() => void) | undefined;
  function settle(result?: ToolResult<Output>): void {
    if (settled) return;
    settled = true;
    const observed = result ? resolveExternalToolUsage(toolName, result) : undefined;
    const usage = observed
      ?? (paid && !(result && didToolAvoidExternalCharge(result))
        ? { known: false as const }
        : undefined);
    releaseUncertainty?.();
    if (usage?.known !== false && reserve) ledger.release(reserve);
    if (usage) {
      const cost = ledger.recordCharge(usage.known ? usage.estimatedCostUsd : 0, usage.known);
      publishCost(cost);
      options.recordUsage(usage);
    } else if (reserve) publishCost(0);
  }

  let result: ToolResult<Output> | undefined;
  try {
    result = await execute(settle);
    return result;
  } finally {
    if (!settled) {
      const pending = paid && result?.failure?.details?.executionSettled === false
        && !didToolAvoidExternalCharge(result)
        && resolveExternalToolUsage(toolName, result)?.known !== true;
      if (pending) {
        // Keep the reservation until the execution owner can report its final result.
        releaseUncertainty = ledger.holdUncertainCharge();
        publishCost(0);
      } else settle(result);
    }
  }
}
