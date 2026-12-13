import type { CoBunConfig } from "@cobun-oven/config";
import {
  isProviderError,
  readCompletedModelStream,
  projectModelInputTokens,
  type ModelChatInput,
  type ModelEvent,
  type ModelProvider,
  type TokenUsage,
} from "@cobun-oven/model-providers";
import { AgentLoopExecutionError } from "./AgentRunOutcome.js";
import type { SessionUsageLedger } from "./SessionUsageLedger.js";

interface ModelRequestPolicy {
  ledger: SessionUsageLedger;
  budgetLimit: number;
  pricing: CoBunConfig["pricing"][string] | undefined;
  publishCost: (cost: number) => void;
  onUsageSettled?: (usage: TokenUsage) => void;
}

/** Even opaque thinking and empty deltas prove delivery. Never replay them as a rejection. */
export function isModelResponseEvidence(event: ModelEvent): boolean {
  return event.type !== "done" && event.type !== "error";
}

/** Transport evidence shared by the budget ledger and the model retry decision. */
export function wasModelRequestRejected(error: unknown): boolean {
  return isProviderError(error) && !error.partialOutput && error.delivery !== "uncertain"
    && (error.delivery === "not_sent" || [
      "OVERLOADED",
      "AUTH",
      "QUOTA",
      "RATE_LIMIT",
      "INVALID_REQUEST",
      "CONTEXT_WINDOW_EXCEEDED",
    ].includes(error.code));
}

/** One admission and accounting boundary for primary and auxiliary model calls. */
export async function* runAgentModelRequest(
  provider: Pick<ModelProvider, "chat" | "estimateImageTokens">,
  input: ModelChatInput,
  policy: ModelRequestPolicy,
): AsyncIterable<ModelEvent> {
  input.abortSignal?.throwIfAborted();
  const { ledger, pricing, budgetLimit, publishCost } = policy;
  const remaining = ledger.remainingBudget(budgetLimit);
  if (remaining <= 0) throw budgetExceeded();

  let maxTokens = input.maxTokens ?? 1024;
  let reservedCost = 0;
  const releaseUnpriced = pricing ? undefined : ledger.holdUncertainCharge();
  if (pricing) {
    const inputTokens = projectModelInputTokens(input, provider);
    const inputRate = Math.max(
      pricing.inputCostPer1M,
      pricing.cacheReadCostPer1M ?? 0,
      pricing.cacheWriteCostPer1M ?? 0,
    );
    const inputCost = (inputTokens * inputRate) / 1_000_000;
    if (inputCost >= remaining) throw budgetExceeded();
    if (pricing.outputCostPer1M > 0)
      maxTokens = Math.min(
        maxTokens,
        Math.floor(
          ((remaining - inputCost) * 1_000_000) / pricing.outputCostPer1M,
        ),
      );
    if (maxTokens < 1) throw budgetExceeded();
    reservedCost = inputCost + (maxTokens * pricing.outputCostPer1M) / 1_000_000;
    // A single synchronous reserve closes the gap between concurrent admissions.
    ledger.reserve(Math.min(remaining, reservedCost), budgetLimit);
    reservedCost = Math.min(remaining, reservedCost);
  }
  try {
    // A persisted unpriced hold makes recovery conservative if the process dies before a receipt.
    publishCost(0);
  } catch (error) {
    releaseUnpriced?.();
    ledger.release(reservedCost);
    throw error;
  }

  let usage: TokenUsage | undefined;
  let settled = false;
  let streamFinished = false;
  let responseObserved = false;
  function settleReceipt(receipt: TokenUsage): void {
    // Some adapters report cumulative progress. Only a terminal receipt is durable before EOF.
    const cost = ledger.recordModel(receipt, pricing);
    ledger.release(receipt.incomplete ? Math.min(cost, reservedCost) : reservedCost);
    releaseUnpriced?.();
    settled = true;
    publishCost(cost);
    policy.onUsageSettled?.(receipt);
  }

  let definitelyRejected = false;
  try {
    // The owning harness decides whether another request is safe to retry.
    for await (const event of readCompletedModelStream(
      provider.chat({
        ...input,
        maxTokens,
        retryBudget: 0,
      }),
      input.abortSignal,
    )) {
      responseObserved ||= isModelResponseEvidence(event);
      if (event.type === "usage" && !settled) {
        usage = event.usage;
        if (event.final) settleReceipt(usage);
      }
      if (event.type === "done") streamFinished = true;
      yield event;
    }
  } catch (error: unknown) {
    definitelyRejected = !responseObserved && wasModelRequestRejected(error);
    throw error;
  } finally {
    // On cancellation, transport loss, or missing usage, a remote charge may
    // still exist. Keep the durable hold instead of granting that budget again.
    if (!settled) {
      if (usage) settleReceipt(streamFinished ? usage : { ...usage, incomplete: true });
      else {
        if (definitelyRejected) ledger.release(reservedCost);
        else ledger.recordCharge(0, false);
        releaseUnpriced?.();
        publishCost(0);
      }
    }
  }
}

function budgetExceeded(): AgentLoopExecutionError {
  return new AgentLoopExecutionError(
    "budget_exceeded",
    "The remaining session budget cannot cover this model request, including pending charges.",
  );
}
