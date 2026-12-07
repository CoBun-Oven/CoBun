import type { CoBunConfig } from "@cobun-oven/config";
import type { ModelProvider, CoBunMessage, TokenUsage } from "@cobun-oven/model-providers";
import {
  isProviderError,
  resolveModelCapabilities,
  projectHistoryTokens,
  modelImageTokenEstimator,
  type ImageTokenEstimator,
} from "@cobun-oven/model-providers";
import { estimateTokenCount, truncateTextToTokenBudget } from "@cobun-oven/shared";
import {
  isTaskInstructionMessage,
  isVolatileContextMessage,
  isVolatileTaskStateBlock,
} from "./MessageBuilder.js";

const DEFAULT_MODEL_CONTEXT_TOKENS = 128_000;

export interface ContextWindowStatus {
  model: string;
  advertisedContextTokens: number;
  maxContextTokens: number;
  reservedOutputTokens: number;
  compactAtTokens: number;
  estimatedHistoryTokens: number;
  utilization: number;
  capabilitySource: "provider" | "safe-default";
}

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

export interface ContextWindowInput {
  model: string;
  config: CoBunConfig;
  provider: ModelProvider;
  history: CoBunMessage[];
}

/** Estimate context occupancy without treating image transport bytes as text tokens.
 * The image allowance is conservative and provider-independent, not billing usage.
 */
export function estimateHistoryTokens(
  history: readonly CoBunMessage[],
  imageTokens?: ImageTokenEstimator,
): number {
  return projectHistoryTokens(history, imageTokens);
}

/** Resolves the safe input and output budgets for one concrete model. */
export function resolveContextWindowStatus(
  input: ContextWindowInput,
): ContextWindowStatus {
  const { model, config, provider, history } = input;
  const modelCapabilities = resolveModelCapabilities(provider, model);

  const advertisedContextTokens = Math.max(
    1,
    Math.floor(
      modelCapabilities.maxContextTokens || DEFAULT_MODEL_CONTEXT_TOKENS,
    ),
  );
  const effectiveContextPercent = Math.max(
    0.5,
    Math.min(1, modelCapabilities.effectiveContextWindowPercent ?? 1),
  );
  const maxContextTokens = Math.max(
    1,
    Math.floor(advertisedContextTokens * effectiveContextPercent),
  );
  const configuredMaxOutputTokens = model === config.models.fast
    ? (config.agent?.fastMaxOutputTokens ?? 32768)
    : (config.agent?.maxOutputTokens ?? 16_384);
  const modelMaxOutputTokens = modelCapabilities.maxOutputTokens || configuredMaxOutputTokens;
  const maxOutputByContext = Math.max(1, Math.floor(maxContextTokens * 0.25));
  const reservedOutputTokens = Math.max(
    1,
    Math.min(
      configuredMaxOutputTokens,
      modelMaxOutputTokens,
      maxOutputByContext,
      Math.max(1, maxContextTokens - 1),
    ),
  );
  const threshold = Math.max(
    0.5,
    Math.min(0.9, config.context.compactThreshold),
  );
  const compactAtTokens = Math.max(
    1,
    Math.min(
      maxContextTokens - reservedOutputTokens,
      Math.floor(maxContextTokens * threshold),
    ),
  );
  const estimatedHistoryTokens = estimateHistoryTokens(
    history,
    modelImageTokenEstimator(provider, model),
  );

  return {
    model,
    advertisedContextTokens,
    maxContextTokens,
    reservedOutputTokens,
    compactAtTokens,
    estimatedHistoryTokens,
    utilization: estimatedHistoryTokens / maxContextTokens,
    capabilitySource: modelCapabilities.maxContextTokens
      ? "provider"
      : "safe-default",
  };
}

/** Detects provider errors that can be recovered by shrinking the prompt. */
export function isContextWindowError(error: unknown): boolean {
  if (isProviderError(error)) {
    return error.code === "CONTEXT_WINDOW_EXCEEDED";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (isOutputTokenLimitError(message)) return false;
  return /(?:maximum context length|context(?: length| window)?.*(?:exceed|too long|maximum|max)|prompt is too long|input tokens?.*(?:exceed|limit))/i
    .test(
      message,
    );
}

/** Detects a completed request whose response exceeded the output allowance. */
export function isOutputTokenLimitError(error: unknown): boolean {
  if (isProviderError(error)) return error.code === "OUTPUT_LIMIT";
  const message = error instanceof Error ? error.message : String(error);
  return /(?:model output.*(?:truncated|token limit)|output tokens?.*(?:exceed|limit)|finish(?:_reason)?.*(?:length|max_tokens)|configured output token limit)/i
    .test(
      message,
    );
}

/** Compacts a history copy without mutating the caller's live state. */
export function compactHistoryMessages(
  sourceHistory: CoBunMessage[],
  options: {
    mode: "manual" | "automatic";
    compactAtTokens: number;
    targetHistoryTokens?: number;
    imageTokens?: ImageTokenEstimator;
  },
): CompactedHistory {
  const { mode } = options;
  const estimate = (messages: readonly CoBunMessage[]) =>
    estimateHistoryTokens(messages, options.imageTokens);
  let history = structuredClone(sourceHistory);
  const beforeTokens = estimate(history);
  const protectedTailSize = Math.min(
    mode === "manual" ? 8 : 16,
    Math.max(4, Math.floor(history.length / 3)),
  );
  const compactBoundary = Math.max(0, history.length - protectedTailSize);
  const toolCallIndex = indexToolCalls(history);
  const latestTouchIndexByPath = indexLatestFileTouches(history, toolCallIndex);
  let strippedThinkingBlocks = 0;
  let deduplicatedReads = 0;
  let truncatedToolResults = 0;

  for (let index = 0; index < compactBoundary; index++) {
    const message = history[index];
    if (
      message.role === "assistant"
      && message.content.some((block) => block.type !== "thinking")
    ) {
      const nextContent = message.content.filter((block) => block.type !== "thinking");
      const removed = message.content.length - nextContent.length;
      if (removed > 0) {
        message.content = nextContent;
        strippedThinkingBlocks += removed;
      }
    }

    for (const block of message.content) {
      if (block.type === "tool_result") {
        const call = toolCallIndex.get(block.toolResult.toolCallId);
        const content = block.toolResult.content;
        if (
          !block.toolResult.isError
          && call?.filePath
          && isReadTool(call.name)
          && (latestTouchIndexByPath.get(call.filePath) ?? -1) > index
          && content.length > 200
        ) {
          block.toolResult.content =
            `[Superseded observation: ${call.name}(${call.filePath}) — file was later re-read or modified; ${content.length} chars omitted]`;
          deduplicatedReads++;
          truncatedToolResults++;
          continue;
        }
        if (block.toolResult.isError) {
          if (content.length > 860) {
            const headChars = 240;
            const tailChars = 560;
            const omitted = Math.max(0, content.length - headChars - tailChars);
            block.toolResult.content = compactHeadTail(
              content,
              headChars,
              tailChars,
              `... [${omitted} chars omitted; error head & tail preserved] ...`,
            );
            truncatedToolResults++;
          }
          continue;
        }
        if (content.length > 400) {
          const label = call?.target
            ? `${block.toolResult.name}(${call.target})`
            : block.toolResult.name;
          const preview = content.slice(0, 160).replace(/\s+/g, " ").trim();
          block.toolResult.content =
            `[Observation masked: ${label} — ${content.length} chars omitted; re-fetch if needed]\n${preview}`;
          truncatedToolResults++;
        }
      } else if (
        block.type === "text"
        && message.role === "tool"
        && block.text.length > 400
      ) {
        const preview = block.text.slice(0, 160).replace(/\s+/g, " ").trim();
        block.text =
          `[Observation masked: tool output — ${block.text.length} chars omitted]\n${preview}`;
        truncatedToolResults++;
      }
    }
  }

  const targetTokens = Math.max(
    256,
    Math.floor(
      options.targetHistoryTokens
        ?? (mode === "manual"
          ? beforeTokens * 0.6
          : options.compactAtTokens * 0.7),
    ),
  );
  const activePromptIndex = history.map(isTaskInstructionMessage).lastIndexOf(true);
  const activePrompt = history[activePromptIndex];
  const preceding = history[activePromptIndex - 1];
  const activeContext = activePrompt
    ? history.find((message) =>
      isVolatileContextMessage(message) && message.metadata?.forMessageId === activePrompt.id
    )
      ?? (preceding && isVolatileContextMessage(preceding) ? preceding : undefined)
    : undefined;

  const tokensAfterTruncation = estimate(history);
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
    const preserve = (message: CoBunMessage) =>
      message === activePrompt || message === activeContext;
    const dropped = prefix.filter((message) => !preserve(message));
    if (dropped.length > 0) {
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
  const changed = truncatedToolResults > 0
    || contextResult.truncated > 0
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

  return {
    history,
    ...(droppedHistory ? { droppedHistory, summaryMessageId } : {}),
    ...(previousSummary ? { previousSummary } : {}),
    ...(newlyDroppedHistory ? { newlyDroppedHistory } : {}),
    mode,
    beforeTokens,
    afterTokens,
    truncatedToolResults,
    truncatedContextMessages: contextResult.truncated,
    droppedMessages,
    strippedThinkingBlocks,
    deduplicatedReads,
    changed,
  };
}

const SEMANTIC_SUMMARY_MIN_DIGEST_CHARS = 400;
const SEMANTIC_SUMMARY_DIGEST_TOKEN_BUDGET = 8_000;

export interface SemanticCompactionOptions {
  /** Cancel the summarizer when the owning Agent run is interrupted. */
  abortSignal?: AbortSignal;
  /** Account usage in the owning run's cost and telemetry ledger. */
  onUsage?: (usage: TokenUsage) => void;
  digestTokenBudget?: number;
  maxOutputTokens?: number;
  /** Prior compaction summary to merge with newly dropped turns. */
  previousSummary?: string;
}

/**
 * Replace the mechanical snippet summary with a fast-model semantic summary
 * of the dropped turns. Returns null on any failure so the caller keeps the
 * mechanical summary — compaction must never depend on a model call.
 */
export async function buildSemanticCompactionSummary(
  dropped: CoBunMessage[],
  provider: Pick<ModelProvider, "chat">,
  fastModel: string,
  options: SemanticCompactionOptions = {},
): Promise<string | null> {
  const { previousSummary: extractedPrior, newlyDropped } = extractPreviousSummary(dropped);
  const priorSummary = options.previousSummary?.trim() || extractedPrior;
  if (!fastModel || newlyDropped.length === 0 || (options.digestTokenBudget ?? 6000) < 256) {
    return null;
  }
  const digest = buildDroppedHistoryDigest(
    newlyDropped,
    Math.min(
      options.digestTokenBudget ?? SEMANTIC_SUMMARY_DIGEST_TOKEN_BUDGET,
      SEMANTIC_SUMMARY_DIGEST_TOKEN_BUDGET,
    ),
  );
  if (!priorSummary && digest.length < SEMANTIC_SUMMARY_MIN_DIGEST_CHARS) return null;
  if (!digest) return null;

  const sectionsSpec = [
    "Format with these exact sections:",
    "## Session Intent & Constraints",
    "## Files & Artifacts",
    "## Decisions & Rejected Approaches",
    "## Errors & Resolutions",
    "## Current State & Next Steps",
    "Output plain markdown under 500 words. Be concrete and factual; preserve exact file paths, identifiers, and error messages. No preamble.",
  ];
  const prompt = priorSummary
    ? [
      "Incrementally merge NEWLY COMPACTED TURNS into PRIOR SUMMARY for a coding agent continuing this task.",
      "Retain all still-relevant goals, constraints, exact file paths, decisions, errors, and unresolved steps while marking completed work as done.",
      ...sectionsSpec,
      "",
      "--- PRIOR SUMMARY ---",
      stripArtifactSection(priorSummary),
      "--- END PRIOR SUMMARY ---",
      "",
      "--- NEWLY COMPACTED TURNS ---",
      digest,
      "--- END NEWLY COMPACTED TURNS ---",
    ].join("\n")
    : [
      "Summarize this compacted conversation history for a coding agent that must continue the task.",
      ...sectionsSpec,
      "",
      "--- HISTORY START ---",
      digest,
      "--- HISTORY END ---",
    ].join("\n");

  try {
    let text = "";
    let completed = false;
    for await (const event of provider.chat({
      model: fastModel,
      messages: [
        {
          id: `msg_compaction_semantic_${Date.now()}`,
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: prompt }],
        },
      ],
      tools: [],
      thinking: { enabled: false },
      maxTokens: Math.min(options.maxOutputTokens ?? 1200, 1200),
      abortSignal: options.abortSignal,
      retryBudget: 0,
    })) {
      if (event.type === "usage") options.onUsage?.(event.usage);
      if (options.abortSignal?.aborted) return null;
      if (event.type === "text_delta") {
        text += event.text;
        if (text.length > 8_000) return null;
      }
      if (event.type === "error") return null;
      if (event.type === "done") completed = true;
    }
    const cleaned = text.trim();
    if (!completed || !cleaned || options.abortSignal?.aborted) return null;
    const body = cleaned.startsWith("[Conversation Summary]")
      ? cleaned
      : `[Conversation Summary]\n${cleaned}`;
    const artifactBlock = formatCompactionArtifacts(
      extractCompactionArtifacts(newlyDropped, priorSummary),
    );
    const parts = [body];
    if (artifactBlock && !cleaned.includes("[Compacted Artifacts]")) {
      parts.push(artifactBlock);
    }
    parts.push("Rely on recent turns for exact current instructions.");
    return parts.join("\n");
  } catch {
    return null;
  }
}

function buildDroppedHistoryDigest(dropped: CoBunMessage[], tokenBudget: number): string {
  const lines: string[] = [];
  for (const message of dropped) {
    if (isCompactionSummaryMessage(message)) continue;
    const charLimit = message.role === "user"
      ? 1_200
      : message.role === "assistant"
      ? 900
      : 600;
    const text = message.content
      .map((block) => {
        if (block.type === "text") return block.text;
        if (block.type === "tool_call") {
          return `[tool_call ${block.toolCall.name} ${block.toolCall.arguments.slice(0, 240)}]`;
        }
        if (block.type === "tool_result") {
          const preview = block.toolResult.isError
            ? compactHeadTail(
              block.toolResult.content,
              180,
              280,
              "... [error middle omitted] ...",
            )
            : block.toolResult.content.slice(0, 220);
          return `[tool_result ${block.toolResult.name} ${
            block.toolResult.isError ? "error" : "ok"
          }: ${preview}]`;
        }
        return "";
      })
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text) lines.push(`${message.role}: ${text.slice(0, charLimit)}`);
  }
  return truncateTextToTokenBudget(
    lines.join("\n"),
    tokenBudget,
    "\n... [older turns omitted from digest] ...\n",
  );
}

/** Produces the stable summary inserted before the retained recent tail. */
export function buildCompactionSummary(
  messages: CoBunMessage[],
  previousSummary?: string,
): string {
  const lines = [
    "[Conversation Summary]",
    "Older conversation turns were compacted to preserve context budget. Use this stable summary as background; rely on recent turns for exact current instructions.",
  ];
  const { previousSummary: extractedPrior, newlyDropped } = extractPreviousSummary(messages);
  const prior = previousSummary?.trim() || extractedPrior;
  if (prior) {
    const cleanPrior = stripArtifactSection(prior)
      .replace(/^\[Conversation Summary\]\s*/i, "")
      .replace(/Rely on recent turns for exact current instructions\.?\s*$/i, "")
      .trim();
    if (cleanPrior) {
      lines.push("Previous compacted state:", cleanPrior.slice(0, 1_200));
    }
  }

  const snippets: string[] = [];
  for (const message of newlyDropped.slice(-24)) {
    const text = message.content
      .map((block) => {
        if (block.type === "text") return block.text;
        if (block.type === "tool_call")
          return `tool_call:${block.toolCall.name}`;
        if (block.type === "tool_result") {
          return `tool_result:${block.toolResult.name}:${
            block.toolResult.isError ? "error" : "ok"
          }`;
        }
        return "";
      })
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text) snippets.push(`- ${message.role}: ${text.slice(0, 240)}`);
  }

  lines.push(
    ...(snippets.length > 0
      ? snippets.slice(-12)
      : prior
      ? []
      : ["- No compactable text content was found."]),
  );

  const artifactBlock = formatCompactionArtifacts(
    extractCompactionArtifacts(newlyDropped, prior),
  );
  if (artifactBlock) lines.push(artifactBlock);
  return lines.join("\n");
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

function truncateVolatileContextToBudget(
  sourceHistory: CoBunMessage[],
  targetTokens: number,
  estimate: (messages: readonly CoBunMessage[]) => number,
): { history: CoBunMessage[]; truncated: number } {
  const history = sourceHistory;
  let currentTokens = estimate(history);
  if (currentTokens <= targetTokens) return { history, truncated: 0 };

  const candidates = history
    .flatMap((message) =>
      isVolatileContextMessage(message)
        ? message.content.flatMap((block, index) =>
          block.type === "text" && !isVolatileTaskStateBlock(message, index)
            ? [{ block, tokens: estimateTokenCount(block.text) }]
            : []
        )
        : []
    )
    .sort((left, right) => right.tokens - left.tokens);
  let truncated = 0;

  for (const candidate of candidates) {
    if (currentTokens <= targetTokens) break;
    const excess = currentTokens - targetTokens;
    const desiredTokens = Math.max(256, candidate.tokens - excess - 64);
    const nextText = truncateTextToTokenBudget(
      candidate.block.text,
      desiredTokens,
      "\n\n... [volatile context compacted to fit model window] ...\n\n",
    );
    if (nextText === candidate.block.text) continue;
    candidate.block.text = nextText;
    truncated++;
    currentTokens = estimate(history);
  }
  return { history, truncated };
}

function truncateToolResultsToBudget(
  history: CoBunMessage[],
  targetTokens: number,
  estimate: (messages: readonly CoBunMessage[]) => number,
): number {
  const candidates = history.flatMap((message) => message.content)
    .flatMap((block) =>
      block.type === "tool_result"
        ? [{ result: block.toolResult, tokens: estimateTokenCount(block.toolResult.content) }]
        : []
    )
    .sort((left, right) => right.tokens - left.tokens);
  let currentTokens = estimate(history);
  let truncated = 0;
  for (const { result, tokens } of candidates) {
    if (currentTokens <= targetTokens) break;
    const target = Math.max(256, tokens - (currentTokens - targetTokens) - 64);
    if (target >= tokens) continue;
    if (result.isError) {
      const charBudget = Math.max(300, target * 3);
      const headChars = Math.floor(charBudget * 0.3);
      const tailChars = Math.floor(charBudget * 0.7);
      const compacted = compactHeadTail(
        result.content,
        headChars,
        tailChars,
        "\n... [tool error compacted; head & tail preserved] ...\n",
      );
      result.content = compacted.length < result.content.length
        ? compacted
        : truncateTextToTokenBudget(
          result.content,
          target,
          "\n... [tool result compacted to fit the model window] ...\n",
        );
    } else {
      result.content = truncateTextToTokenBudget(
        result.content,
        target,
        "\n... [tool result compacted to fit the model window] ...\n",
      );
    }
    currentTokens = estimate(history);
    truncated++;
  }
  return truncated;
}

interface IndexedToolCall {
  name: string;
  target?: string;
  filePath?: string;
  command?: string;
}

interface CompactionArtifacts {
  modifiedFiles: string[];
  inspectedFiles: string[];
  commands: string[];
}

const READ_TOOL_NAMES = new Set([
  "read_file",
  "view_file",
  "read",
  "cat",
  "get_file",
  "open_file",
]);

const WRITE_TOOL_NAMES = new Set([
  "write_file",
  "edit_file",
  "patch_file",
  "apply_patch",
  "replace_file_content",
  "multi_replace_file_content",
  "delete_file",
  "remove_file",
  "create_file",
  "str_replace",
]);

const COMMAND_TOOL_NAMES = new Set([
  "run_command",
  "bash",
  "shell",
  "exec",
  "terminal",
  "run_shell",
]);

function isReadTool(name: string): boolean {
  return READ_TOOL_NAMES.has(name.trim().toLowerCase());
}

function isWriteTool(name: string): boolean {
  return WRITE_TOOL_NAMES.has(name.trim().toLowerCase());
}

function isCommandTool(name: string): boolean {
  return COMMAND_TOOL_NAMES.has(name.trim().toLowerCase());
}

function isCompactionSummaryMessage(message: CoBunMessage): boolean {
  return message.metadata?.kind === "history_compaction_summary";
}

function safeParseToolArgs(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractStringArg(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

function indexToolCalls(history: readonly CoBunMessage[]): Map<string, IndexedToolCall> {
  const index = new Map<string, IndexedToolCall>();
  for (const message of history) {
    for (const block of message.content) {
      if (block.type !== "tool_call") continue;
      const args = safeParseToolArgs(block.toolCall.arguments);
      const filePath = args
        ? extractStringArg(args, [
          "path",
          "filePath",
          "file_path",
          "targetFile",
          "TargetFile",
          "filename",
          "AbsolutePath",
        ])
        : undefined;
      const command = args
        ? extractStringArg(args, ["command", "cmd", "CommandLine"])
        : undefined;
      const rawTarget = filePath
        ?? command
        ?? (args ? extractStringArg(args, ["query", "pattern", "url", "Url"]) : undefined);
      index.set(block.toolCall.id, {
        name: block.toolCall.name,
        ...(filePath ? { filePath } : {}),
        ...(command ? { command } : {}),
        ...(rawTarget ? { target: rawTarget.replace(/\s+/g, " ").slice(0, 80) } : {}),
      });
    }
  }
  return index;
}

function indexLatestFileTouches(
  history: readonly CoBunMessage[],
  toolCallIndex: ReadonlyMap<string, IndexedToolCall>,
): Map<string, number> {
  const latest = new Map<string, number>();
  for (let index = 0; index < history.length; index++) {
    for (const block of history[index].content) {
      if (block.type === "tool_call") {
        const call = toolCallIndex.get(block.toolCall.id);
        if (call?.filePath && (isReadTool(call.name) || isWriteTool(call.name))) {
          latest.set(call.filePath, index);
        }
      } else if (block.type === "tool_result" && !block.toolResult.isError) {
        const call = toolCallIndex.get(block.toolResult.toolCallId);
        if (call?.filePath && (isReadTool(call.name) || isWriteTool(call.name))) {
          latest.set(call.filePath, Math.max(latest.get(call.filePath) ?? -1, index));
        }
      }
    }
  }
  return latest;
}

function compactHeadTail(
  text: string,
  headChars: number,
  tailChars: number,
  marker: string,
): string {
  if (text.length <= headChars + tailChars + marker.length + 16) {
    return text;
  }
  const head = text.slice(0, Math.max(1, headChars)).trimEnd();
  const tail = text.slice(-Math.max(1, tailChars)).trimStart();
  return `${head}\n${marker}\n${tail}`;
}

function extractPreviousSummary(dropped: readonly CoBunMessage[]): {
  previousSummary?: string;
  newlyDropped: CoBunMessage[];
} {
  let previousSummary: string | undefined;
  const newlyDropped: CoBunMessage[] = [];
  for (const message of dropped) {
    if (isCompactionSummaryMessage(message)) {
      const text = message.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n")
        .trim();
      if (text) previousSummary = text;
    } else {
      newlyDropped.push(message);
    }
  }
  return {
    ...(previousSummary ? { previousSummary } : {}),
    newlyDropped,
  };
}

function stripArtifactSection(summaryText: string): string {
  return summaryText
    .replace(
      /\n?\[Compacted Artifacts\][\s\S]*?(?=\nRely on recent turns for exact current instructions\.|$)/m,
      "",
    )
    .trim();
}

function extractCompactionArtifacts(
  messages: readonly CoBunMessage[],
  previousSummary?: string,
): CompactionArtifacts {
  const modifiedSet = new Set<string>();
  const inspectedSet = new Set<string>();
  const commandList: string[] = [];

  if (previousSummary) {
    const match = previousSummary.match(/\[Compacted Artifacts\]\s*([\s\S]*?)(?=\n\[|$)/);
    if (match) {
      for (const line of match[1].split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("- Modified files:")) {
          for (const item of trimmed.slice("- Modified files:".length).split(",")) {
            const cleaned = item.trim();
            if (cleaned) modifiedSet.add(cleaned);
          }
        } else if (trimmed.startsWith("- Inspected files:")) {
          for (const item of trimmed.slice("- Inspected files:".length).split(",")) {
            const cleaned = item.trim();
            if (cleaned) inspectedSet.add(cleaned);
          }
        } else if (trimmed.startsWith("- Commands:")) {
          for (const item of trimmed.slice("- Commands:".length).split(";")) {
            const cleaned = item.trim();
            if (cleaned && !commandList.includes(cleaned)) commandList.push(cleaned);
          }
        }
      }
    }
  }

  const callIndex = indexToolCalls(messages);
  const errorByCallId = new Map<string, boolean>();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === "tool_result") {
        errorByCallId.set(block.toolResult.toolCallId, Boolean(block.toolResult.isError));
      }
    }
  }

  for (const message of messages) {
    for (const block of message.content) {
      if (block.type !== "tool_call") continue;
      const call = callIndex.get(block.toolCall.id);
      if (!call) continue;
      if (call.filePath && isWriteTool(call.name)) {
        modifiedSet.delete(call.filePath);
        modifiedSet.add(call.filePath);
        inspectedSet.delete(call.filePath);
      } else if (call.filePath && isReadTool(call.name) && !modifiedSet.has(call.filePath)) {
        inspectedSet.delete(call.filePath);
        inspectedSet.add(call.filePath);
      } else if (call.command && isCommandTool(call.name)) {
        const compactCmd = call.command.replace(/\s+/g, " ").slice(0, 90);
        const status = errorByCallId.get(block.toolCall.id) ? "error" : "ok";
        const entry = `${compactCmd} (${status})`;
        const existingIndex = commandList.indexOf(entry);
        if (existingIndex >= 0) commandList.splice(existingIndex, 1);
        commandList.push(entry);
      }
    }
  }

  return {
    modifiedFiles: Array.from(modifiedSet).slice(-20),
    inspectedFiles: Array.from(inspectedSet)
      .filter((path) => !modifiedSet.has(path))
      .slice(-15),
    commands: commandList.slice(-8),
  };
}

function formatCompactionArtifacts(artifacts: CompactionArtifacts): string {
  const lines: string[] = [];
  if (artifacts.modifiedFiles.length > 0) {
    lines.push(`- Modified files: ${artifacts.modifiedFiles.join(", ")}`);
  }
  if (artifacts.inspectedFiles.length > 0) {
    lines.push(`- Inspected files: ${artifacts.inspectedFiles.join(", ")}`);
  }
  if (artifacts.commands.length > 0) {
    lines.push(`- Commands: ${artifacts.commands.join("; ")}`);
  }
  return lines.length > 0 ? `[Compacted Artifacts]\n${lines.join("\n")}` : "";
}
