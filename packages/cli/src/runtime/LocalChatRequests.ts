import type { ChatTool } from "@cobun-oven/chat";
import type { CoBunConfig } from "@cobun-oven/config";
import {
  eventBus,
  resolveSessionModelPrice,
  runAgentModelRequest,
  runBudgetedToolRequest,
  SessionUsageLedger,
  ToolRuntime,
} from "@cobun-oven/core";
import type { ModelProvider } from "@cobun-oven/model-providers";
import type { Session, SessionStore } from "@cobun-oven/session";
import type { CoBunTool, ToolContext } from "@cobun-oven/tools";

/** Bind one locked Chat session to the same durable request accounting used by Task. */
export function createLocalChatRequests(
  config: CoBunConfig,
  provider: ModelProvider,
  store: SessionStore,
  session: Session,
  hasHistory: boolean,
  turnId: string,
) {
  const toolRuntime = new ToolRuntime();
  const ledger = new SessionUsageLedger();
  // Earlier Chat sessions kept tokens without tracking the bill.
  ledger.restore({ ...session, costEstimateKnown: session.costEstimateKnown ?? !hasHistory });
  if (session.costEstimateKnown === undefined) persistUsage();

  function persistUsage() {
    const usage = ledger.snapshot();
    if (!store.updateUsage(session.id, usage)) throw Error("The active chat no longer exists.");
    Object.assign(session, usage);
  }

  function publishCost(turnCost: number) {
    persistUsage();
    eventBus.emitEvent("cost_update", {
      turnCost,
      sessionCost: ledger.costUsd,
      costKnown: ledger.costKnown,
      totalInputTokens: ledger.inputTokens,
      totalCacheReadTokens: ledger.cacheReadTokens,
      totalOutputTokens: ledger.outputTokens,
    });
  }
  const meteredProvider: Pick<ModelProvider, "chat" | "estimateImageTokens"> = {
    estimateImageTokens: provider.estimateImageTokens?.bind(provider),
    chat(input) {
      return runAgentModelRequest(provider, input, {
        ledger,
        budgetLimit: config.budgetLimit,
        pricing: resolveSessionModelPrice(config.pricing, input.model),
        publishCost,
      });
    },
  };

  function webTool<Input>(
    tool: CoBunTool<Input, string>,
    context: Omit<ToolContext, "abortSignal">,
  ): ChatTool {
    return {
      definition: tool,
      independentRead: true,
      async execute(input, signal) {
        const result = await runBudgetedToolRequest(
          tool.name,
          "chat",
          onSettled =>
            toolRuntime.run(
              tool,
              input as Input,
              { ...context, abortSignal: signal },
              { onSettled },
            ),
          {
            config,
            ledger,
            publishCost,
            abortSignal: signal,
            recordUsage: usage => store.appendEvent(session.id, "external_tool_usage", {
              turnId,
              toolName: tool.name,
              ...usage,
            }),
          },
        );
        if (!result.ok) throw new Error(result.error || "The web tool failed.");
        if (result.data !== undefined && typeof result.data !== "string")
          throw Error("Expected a text response from the web tool.");
        return result.data ?? "";
      },
    };
  }
  return { provider: meteredProvider, webTool, toolRuntime };
}
