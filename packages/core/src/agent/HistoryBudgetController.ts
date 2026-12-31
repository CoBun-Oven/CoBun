import type { CoBunTool } from "@cobun-oven/tools";
import { configuredModelIds, roleModel, type CoBunConfig } from "@cobun-oven/config";
import {
  type CoBunMessage,
  type ModelChatInput,
  resolveDeepSeekModelProfile,
  modelImageTokenEstimator,
  type ModelProvider,
  projectModelInputTokens,
} from "@cobun-oven/model-providers";
import { restrictedModel } from "./ModelRouter.js";
import { projectAgentHistory } from "./ReadProgress.js";
import { AgentLoopExecutionError } from "./AgentRunOutcome.js";
import {
  buildSemanticCompactionSummary,
  compactHistoryMessages,
  estimateHistoryTokens,
  resolveContextWindowStatus,
  type ContextWindowStatus,
  type HistoryCompactionStats,
} from "./ContextWindowManager.js";

export interface HistoryCompactionResult extends ContextWindowStatus, HistoryCompactionStats {}

export interface HistoryBudgetControllerContext {
  config: CoBunConfig;
  provider: ModelProvider;
  activeModelForRun?: string;
  modelOverride?: string;
  workspaceRoot?: string;
  resolveTool?: (name: string) => CoBunTool | undefined;
  getHistory: () => CoBunMessage[];
  setHistory: (history: CoBunMessage[]) => void;
  saveHistory: (history: CoBunMessage[], dropped?: readonly CoBunMessage[]) => void;
  runHook: (
    event: "preCompact" | "postCompact",
    meta: { mode: "manual" | "automatic"; status?: "changed" | "unchanged" },
  ) => Promise<{ ok: boolean; output?: string }>;
  chatSummary: (input: ModelChatInput) => ReturnType<ModelProvider["chat"]>;
  getAbortSignal: () => AbortSignal | undefined;
  throwIfAborted: () => void;
}

/** Resolve model-aware context limits and current estimated history usage. */
export function resolveLoopContextWindowStatus(
  context: Pick<
    HistoryBudgetControllerContext,
    "config" | "provider" | "activeModelForRun" | "modelOverride" | "getHistory"
  >,
  modelOverride?: string,
  cachedUsage?: Pick<ContextWindowStatus, "model" | "estimatedHistoryTokens">,
): ContextWindowStatus {
  const model = modelOverride
    || context.activeModelForRun
    || context.modelOverride
    || context.config.models.default;
  return resolveContextWindowStatus({
    model,
    config: context.config,
    provider: context.provider,
    history: cachedUsage?.model === model ? [] : projectAgentHistory(context.getHistory()),
    estimatedHistoryTokens: cachedUsage?.model === model
      ? cachedUsage.estimatedHistoryTokens
      : undefined,
  });
}

/** Execute manual or automatic history compaction while honoring lifecycle hooks and abort state. */
export async function executeHistoryCompaction(
  context: HistoryBudgetControllerContext,
  mode: "manual" | "automatic",
  targetHistoryTokens?: number,
  model?: string,
  summaryMode: "local" | "semantic" = "semantic",
): Promise<HistoryCompactionResult> {
  const preCompactHooks = await context.runHook("preCompact", { mode });
  if (!preCompactHooks.ok) {
    throw new Error(
      preCompactHooks.output || "A blocking pre-compaction hook failed.",
    );
  }
  const status = resolveLoopContextWindowStatus(context, model);
  const imageTokens = modelImageTokenEstimator(context.provider, status.model);
  // A mixed gateway exposes its generic provider type even on the DeepSeek lane.
  const preserveToolEvidence = mode === "automatic"
    && Boolean(resolveDeepSeekModelProfile(status.model));
  const {
    history,
    droppedHistory,
    previousSummary,
    newlyDroppedHistory,
    summaryMessageId,
    ...result
  } = compactHistoryMessages(
    context.getHistory(),
    {
      mode,
      compactAtTokens: status.compactAtTokens,
      targetHistoryTokens,
      preserveToolEvidence,
      imageTokens,
      resolveTool: context.resolveTool,
      workspaceRoot: context.workspaceRoot,
    },
  );
  if (result.changed) {
    const summary = history.find((message) => message.id === summaryMessageId)
      ?.content.find((block) => block.type === "text");
    const messagesToSummarize = newlyDroppedHistory ?? droppedHistory;
    if (summaryMode === "semantic" && (messagesToSummarize?.length || previousSummary) && summary) {
      const providerModels = configuredModelIds(
        context.config.providers[context.provider.id] ?? {},
      );
      const preferredSummarizer = roleModel(context.config, "summarizer");
      const fast = roleModel(context.config, "fast");
      const summaryModel = restrictedModel(context.config.models.default, context.modelOverride)
        ?? (preferredSummarizer && providerModels.includes(preferredSummarizer)
          ? preferredSummarizer
          : providerModels.includes(fast)
          ? fast
          : status.model);
      const summaryWindow = resolveLoopContextWindowStatus(context, summaryModel);
      const maxOutputTokens = Math.min(1200, summaryWindow.reservedOutputTokens);
      const semantic = await buildSemanticCompactionSummary(
        messagesToSummarize ?? [],
        { chat: context.chatSummary },
        summaryModel,
        {
          abortSignal: context.getAbortSignal(),
          digestTokenBudget:
            (summaryWindow.maxInputTokens ?? summaryWindow.maxContextTokens - maxOutputTokens)
            - 512,
          maxOutputTokens,
          preserveToolEvidence,
          previousSummary,
        },
      );
      if (semantic) {
        const mechanical = summary.text;
        summary.text = semantic;
        const afterTokens = estimateHistoryTokens(history, imageTokens);
        const limit = Math.max(
          result.afterTokens,
          targetHistoryTokens ?? Math.floor(result.beforeTokens * 0.6),
        );
        if (afterTokens < result.beforeTokens && afterTokens <= limit)
          result.afterTokens = afterTokens;
        else summary.text = mechanical;
      }
    }
    context.throwIfAborted();
    context.saveHistory(history, droppedHistory);
    context.setHistory(history);
  }
  const finalResult = { ...resolveLoopContextWindowStatus(context, status.model), ...result };
  const postCompactHooks = await context.runHook("postCompact", {
    mode,
    status: result.changed ? "changed" : "unchanged",
  });
  if (!postCompactHooks.ok) {
    throw new Error(
      postCompactHooks.output || "A blocking post-compaction hook failed.",
    );
  }
  return finalResult;
}

/** Compact history automatically if needed and reject requests that still exceed model input budget. */
export async function enforceRequestContextBudget(
  context: HistoryBudgetControllerContext,
  request: {
    model: string;
    system: string;
    messages: CoBunMessage[];
    tools?: ModelChatInput["tools"];
    memory?: string;
    attemptsLeft?: number;
  },
): Promise<HistoryCompactionResult | null> {
  const { model, system, messages, tools } = request;
  const status = resolveLoopContextWindowStatus(context, model);
  const imageTokens = modelImageTokenEstimator(context.provider, model);
  const overhead = projectModelInputTokens(
    { model, system, tools, messages: [] },
    context.provider,
  ) - estimateHistoryTokens([], imageTokens);
  const estimate = (history: CoBunMessage[]) =>
    overhead
    + estimateHistoryTokens(
      projectAgentHistory(history, request.memory, request.attemptsLeft),
      imageTokens,
    );
  const requestTokens = estimate(messages);
  if (requestTokens <= status.compactAtTokens) return null;

  const result = context.config.context.autoCompact
    ? await executeHistoryCompaction(
      context,
      "automatic",
      Math.max(256, status.compactAtTokens - overhead),
      model,
    )
    : null;
  const inputLimit = status.maxInputTokens ?? status.maxContextTokens - status.reservedOutputTokens;
  if (estimate(context.getHistory()) > inputLimit) {
    throw new AgentLoopExecutionError(
      "execution_error",
      `The current task exceeds ${model}'s context budget (${inputLimit.toLocaleString()} input tokens estimated available). Shorten the input, remove attachments, or choose a larger-context model.`,
    );
  }
  return result;
}

/** Format a concise human-readable summary of an automatic compaction pass. */
export function formatAutomaticCompactionNotice(result: HistoryCompactionResult): string | null {
  if (!result.changed) return null;
  const extras: string[] = [];
  if ((result.strippedThinkingBlocks ?? 0) > 0) {
    extras.push(`cleared ${result.strippedThinkingBlocks} thinking blocks`);
  }
  if ((result.deduplicatedReads ?? 0) > 0) {
    extras.push(`deduped ${result.deduplicatedReads} re-reads`);
  }
  const suffix = extras.length > 0 ? `, ${extras.join(", ")}` : "";
  return `✔ Context compacted for ${result.model}: ${result.beforeTokens.toLocaleString()} → ${result.afterTokens.toLocaleString()} estimated tokens; truncated ${result.truncatedToolResults} tool outputs and ${result.truncatedContextMessages} context blocks, summarized ${result.droppedMessages} older messages${suffix}.`;
}
