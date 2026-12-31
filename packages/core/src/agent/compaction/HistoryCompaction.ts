import { stripLegacyProjectMemory } from "../../memory/MemoryProjection.js";
import type { CoBunTool } from "@cobun-oven/tools";
import { archiveRepairFeedback } from "../../verification/RepairFeedback.js";
import { archivedRepairAttempts, isVerificationFeedback } from "../../verification/RepairBudget.js";
import { preserveToolRecovery } from "../InterruptedToolReplay.js";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import type { ImageTokenEstimator } from "@cobun-oven/model-providers";
import { truncateTextToTokenBudget } from "@cobun-oven/shared";
import { estimateHistoryTokens } from "../ModelContextWindow.js";
import {
  currentTaskInstructions,
  isVolatileContextMessage,
  isVolatileTaskStateBlock,
  findTaskContextIndex,
  findTaskStateDeltaIndex,
  TASK_STATE_DELTA_MESSAGE_KIND,
} from "../MessageBuilder.js";
import { buildCompactionSummary, extractPreviousSummary } from "./Summary.js";
import {
  reduceOlderMessages,
  truncateVolatileContextToBudget,
  truncateToolResultsToBudget,
} from "./MessageReduction.js";
export interface HistoryCompactionStats {
  mode: "manual" | "automatic";
  beforeTokens: number;
  afterTokens: number;
  truncatedToolResults: number;
  truncatedContextMessages: number;
  droppedMessages: number;
  strippedThinkingBlocks?: number;
  deduplicatedReads?: number;
  changed: boolean;
}

export interface CompactedHistory extends HistoryCompactionStats {
  history: CoBunMessage[];
  /** Messages removed by Phase 2, available for semantic summarization. */
  droppedHistory?: CoBunMessage[];
  /** Previous compaction summary extracted from dropped messages, if any. */
  previousSummary?: string;
  /** Newly dropped non-summary messages to merge into previousSummary. */
  newlyDroppedHistory?: CoBunMessage[];
  /** Id of the inserted summary message so callers can refine its text. */
  summaryMessageId?: string;
}

/** Compacts a history copy without mutating the caller's live state. */
export function compactHistoryMessages(
  sourceHistory: CoBunMessage[],
  options: {
    mode: "manual" | "automatic";
    compactAtTokens: number;
    targetHistoryTokens?: number;
    imageTokens?: ImageTokenEstimator;
    /** Select the summary boundary before masking observations or stripping reasoning. */
    preserveToolEvidence?: boolean;
    workspaceRoot?: string;
    resolveTool?: (name: string) => CoBunTool | undefined;
  },
): CompactedHistory {
  const { mode } = options;
  const estimate = (messages: readonly CoBunMessage[]) =>
    estimateHistoryTokens(messages, options.imageTokens);
  let history = structuredClone(stripLegacyProjectMemory(sourceHistory));
  const beforeTokens = estimate(history);
  const protectedTailSize = Math.min(
    mode === "manual" ? 8 : 16,
    Math.max(4, Math.floor(history.length / 3)),
  );
  const compactBoundary = Math.max(0, history.length - protectedTailSize);
  const instructions = currentTaskInstructions(history);
  const activePrompt = instructions.at(-1);
  const activePromptIndex = activePrompt ? history.lastIndexOf(activePrompt) : -1;
  const thinkingStripLimit = activePromptIndex >= 0
    ? Math.min(compactBoundary, activePromptIndex)
    : compactBoundary;
  const { strippedThinkingBlocks, deduplicatedReads, truncatedToolResults: masked } =
    options.preserveToolEvidence
      ? { strippedThinkingBlocks: 0, deduplicatedReads: 0, truncatedToolResults: 0 }
      : reduceOlderMessages(history, compactBoundary, thinkingStripLimit);
  let truncatedToolResults = masked;
  const targetTokens = Math.max(
    256,
    Math.floor(
      options.targetHistoryTokens
        ?? (mode === "manual"
          ? beforeTokens * 0.6
          : options.compactAtTokens * 0.7),
    ),
  );
  const taskRoot = instructions[0];
  const sourceRootIndex = taskRoot ? history.indexOf(taskRoot) : -1;
  const preceding = history[activePromptIndex - 1];
  const contextIndex = activePrompt ? findTaskContextIndex(history, activePrompt.id) : -1;
  const taskStateIndex = activePrompt ? findTaskStateDeltaIndex(history, activePrompt.id) : -1;
  const activeContext = history[contextIndex]
    ?? (preceding && isVolatileContextMessage(preceding) && !isVolatileTaskStateBlock(preceding, 0)
      ? preceding
      : undefined);
  const activeTaskState = taskStateIndex > contextIndex ? history[taskStateIndex] : undefined;

  const tokensBeforeStatePruning = estimate(history);
  let truncatedTaskState = 0;
  if (
    activePrompt && activeTaskState && (mode === "manual"
      ? tokensBeforeStatePruning >= 1024
      : tokensBeforeStatePruning > targetTokens)
  ) {
    if (
      contextIndex >= 0 && activeContext?.content[1] && isVolatileTaskStateBlock(activeContext, 1)
    ) {
      activeContext.content.splice(1, 1);
      truncatedTaskState++;
    }
    const countBefore = history.length;
    history = history.filter(message =>
      message === activeTaskState
      || message.metadata?.kind !== TASK_STATE_DELTA_MESSAGE_KIND
      || message.metadata?.forMessageId !== activePrompt.id
    );
    truncatedTaskState += countBefore - history.length;
  }

  const tokensAfterTruncation = truncatedTaskState ? estimate(history) : tokensBeforeStatePruning;
  const shouldSummarize = history.length > 4
    && (mode === "manual"
      ? tokensAfterTruncation >= 1024
      : tokensAfterTruncation > targetTokens);
  let droppedMessages = 0;
  let droppedHistory: CoBunMessage[] | undefined;
  let previousSummary: string | undefined;
  let newlyDroppedHistory: CoBunMessage[] | undefined;
  let summaryMessageId: string | undefined;

  if (shouldSummarize) {
    const minimumRecentMessages = mode === "manual" ? 4 : 2;
    const recentTokenBudget = Math.max(256, Math.floor(targetTokens * 0.8));
    let keptTokens = 0;
    let keptMessages = 0;
    let cutIndex = history.length;

    while (cutIndex > 0) {
      const nextTokens = estimate([history[cutIndex - 1]]);
      if (
        keptMessages >= minimumRecentMessages
        && keptTokens + nextTokens > recentTokenBudget
      ) {
        break;
      }
      cutIndex--;
      keptMessages++;
      keptTokens += nextTokens;
    }

    if (mode === "manual" && cutIndex === 0 && history.length > 4) {
      cutIndex = Math.floor(history.length / 2);
    }
    cutIndex = moveCutBeforeToolExchange(history, cutIndex);

    const prefix = history.slice(0, cutIndex);
    const required = new Set(instructions);
    const preserve = (message: CoBunMessage) =>
      required.has(message)
      || message === activeContext || message === activeTaskState;
    const dropped = prefix.filter((message) => !preserve(message));
    if (dropped.length > 0) {
      if (taskRoot) {
        const rootIndex = history.indexOf(taskRoot);
        let removedRepairs = 0;
        const boundary = activePrompt ? history.indexOf(activePrompt) : -1;
        for (let i = rootIndex + 1; i < cutIndex; i++) {
          if (!isVerificationFeedback(history[i])) continue;
          removedRepairs++;
          if (activePrompt && i > boundary) archiveRepairFeedback(activePrompt, history[i]);
        }
        if (removedRepairs)
          taskRoot.metadata = {
            ...taskRoot.metadata,
            compactedRepairAttempts: archivedRepairAttempts(taskRoot) + removedRepairs,
          };
      }
      droppedMessages = dropped.length;
      droppedHistory = dropped;
      const extracted = extractPreviousSummary(dropped);
      previousSummary = extracted.previousSummary;
      newlyDroppedHistory = extracted.newlyDropped;
      const retained = [...prefix.filter(preserve), ...history.slice(cutIndex)];
      const summaryMessage: CoBunMessage = {
        id: `msg_compaction_summary_${Date.now()}`,
        role: "user",
        createdAt: new Date().toISOString(),
        content: [
          {
            type: "text",
            text: truncateTextToTokenBudget(
              buildCompactionSummary(newlyDroppedHistory, previousSummary),
              Math.max(64, targetTokens - estimate(retained) - 32),
            ),
          },
        ],
        metadata: { kind: "history_compaction_summary" },
      };
      summaryMessageId = summaryMessage.id;
      history = [summaryMessage, ...retained];
    }
  }

  const contextResult = mode === "automatic"
    ? truncateVolatileContextToBudget(history, targetTokens, estimate)
    : { history, truncated: 0 };
  history = contextResult.history;
  if (mode === "automatic" && estimate(history) > targetTokens) {
    truncatedToolResults += truncateToolResultsToBudget(history, targetTokens, estimate);
  }
  const afterTokens = estimate(history);
  const truncatedContextMessages = contextResult.truncated + truncatedTaskState;
  const changed = truncatedToolResults > 0
    || truncatedContextMessages > 0
    || droppedMessages > 0
    || strippedThinkingBlocks > 0;

  if (changed && afterTokens >= beforeTokens) {
    return {
      history: sourceHistory,
      mode,
      beforeTokens,
      afterTokens: beforeTokens,
      truncatedToolResults: 0,
      truncatedContextMessages: 0,
      droppedMessages: 0,
      strippedThinkingBlocks: 0,
      deduplicatedReads: 0,
      changed: false,
    };
  }

  if (changed && sourceRootIndex >= 0)
    preserveToolRecovery(
      sourceHistory,
      history,
      sourceRootIndex,
      options.resolveTool,
      options.workspaceRoot,
    );
  return {
    history,
    ...(droppedHistory ? { droppedHistory, summaryMessageId } : {}),
    ...(previousSummary ? { previousSummary } : {}),
    ...(newlyDroppedHistory ? { newlyDroppedHistory } : {}),
    mode,
    beforeTokens,
    afterTokens,
    truncatedToolResults,
    truncatedContextMessages,
    droppedMessages,
    strippedThinkingBlocks,
    deduplicatedReads,
    changed,
  };
}

function moveCutBeforeToolExchange(
  history: CoBunMessage[],
  initialCutIndex: number,
): number {
  let cutIndex = initialCutIndex;
  while (cutIndex > 0) {
    const message = history[cutIndex];
    if (message.role === "tool") {
      cutIndex--;
      continue;
    }
    const previous = history[cutIndex - 1];
    if (
      previous.role === "assistant"
      && previous.content.some((content) => content.type === "tool_call")
    ) {
      cutIndex--;
      continue;
    }
    break;
  }
  return cutIndex;
}
