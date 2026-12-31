import { taskAnchors, stripTaskAnchors } from "./TaskAnchors.js";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import { estimateTokenCount, truncateTextToTokenBudget } from "@cobun-oven/shared";
import {
  toolOutcome,
  extractCompactionArtifacts,
  formatCompactionArtifacts,
} from "./ToolEvidence.js";
import {
  readCompletedModelStream,
  type ModelProvider,
  type TokenUsage,
} from "@cobun-oven/model-providers";
import { redactSecrets } from "@cobun-oven/shared";
import {
  isCompactionSummaryMessage,
  stripArtifactSection,
  extractPreviousSummary,
  compactHeadTail,
  compactionSummaryContent,
} from "./Summary.js";
const SEMANTIC_SUMMARY_MIN_DIGEST_CHARS = 400;
const SEMANTIC_SUMMARY_DIGEST_TOKEN_BUDGET = 8_000;

export interface SemanticCompactionOptions {
  /** Cancel the summarizer when the owning Agent run is interrupted. */
  abortSignal?: AbortSignal;
  /** Account usage in the owning run's cost and telemetry ledger. */
  onUsage?: (usage: TokenUsage) => void;
  digestTokenBudget?: number;
  /** Let tool results use the existing digest budget, retaining the tail of long logs. */
  preserveToolEvidence?: boolean;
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
  if (options.abortSignal?.aborted) return null;
  const budget = Math.min(
    options.digestTokenBudget ?? SEMANTIC_SUMMARY_DIGEST_TOKEN_BUDGET,
    SEMANTIC_SUMMARY_DIGEST_TOKEN_BUDGET,
  );
  const priorSummary = options.previousSummary?.trim() || extractedPrior;
  const priorBody = priorSummary
    ? truncateTextToTokenBudget(
      redactSecrets(stripArtifactSection(priorSummary)),
      Math.floor(budget * 0.4),
    )
    : "";
  if (!fastModel || newlyDropped.length === 0 || (options.digestTokenBudget ?? 6000) < 256) {
    return null;
  }
  const digest = buildDroppedHistoryDigest(
    newlyDropped,
    budget - estimateTokenCount(priorBody),
    options.preserveToolEvidence,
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
      priorBody,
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
    for await (const event of readCompletedModelStream(
      provider.chat({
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
      }),
      options.abortSignal,
    )) {
      if (event.type === "usage") options.onUsage?.(event.usage);
      if (options.abortSignal?.aborted) return null;
      if (event.type === "text_delta") {
        text += event.text;
        if (text.length > 8_000) return null;
      }
    }
    const cleaned = redactSecrets(stripArtifactSection(text)).trim();
    if (!cleaned || options.abortSignal?.aborted) return null;
    const body = cleaned.startsWith("[Conversation Summary]")
      ? cleaned
      : `[Conversation Summary]\n${cleaned}`;
    const artifactBlock = formatCompactionArtifacts(
      extractCompactionArtifacts(newlyDropped, priorSummary),
    );
    const header = "[Conversation Summary]";
    const parts = [
      header,
      ...taskAnchors(newlyDropped, priorSummary),
      stripTaskAnchors(body).slice(header.length).trim(),
    ];
    if (artifactBlock) {
      parts.push(artifactBlock);
    }
    parts.push("Rely on recent turns for exact current instructions.");
    return redactSecrets(parts.join("\n"));
  } catch {
    return null;
  }
}

function buildDroppedHistoryDigest(
  dropped: CoBunMessage[],
  tokenBudget: number,
  preserveToolEvidence = false,
): string {
  const lines: string[] = [];
  for (const message of dropped) {
    if (isCompactionSummaryMessage(message)) continue;
    if (preserveToolEvidence && message.role === "tool") {
      // Keep parallel results separate. A verbose first tool must not erase its siblings.
      for (const block of message.content) {
        if (block.type !== "tool_result") continue;
        const result = block.toolResult;
        const evidence = truncateTextToTokenBudget(
          redactSecrets(result.content).replace(/\s+/g, " ").trim(),
          Math.min(1024, tokenBudget),
          " ... [tool output shortened] ... ",
        );
        lines.push(
          `tool: [tool_result ${redactSecrets(result.name)} ${toolOutcome(result)}: ${evidence}]`,
        );
      }
      continue;
    }
    const charLimit = message.role === "user"
      ? 1_200
      : message.role === "assistant"
      ? 900
      : 600;
    const text = compactionSummaryContent(message)
      .map((block) => {
        if (block.type === "text") return block.text;
        if (block.type === "tool_call") {
          return `[tool_call ${block.toolCall.name} ${
            redactSecrets(block.toolCall.arguments).slice(0, 240)
          }]`;
        }
        if (block.type === "tool_result") {
          const content = redactSecrets(block.toolResult.content);
          const preview = toolOutcome(block.toolResult) !== "ok"
            ? compactHeadTail(
              content,
              180,
              280,
              "... [error middle omitted] ...",
            )
            : content.slice(0, 220);
          return `[tool_result ${block.toolResult.name} ${
            toolOutcome(block.toolResult)
          }: ${preview}]`;
        }
        return "";
      })
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text) lines.push(`${message.role}: ${redactSecrets(text).slice(0, charLimit)}`);
  }
  return truncateTextToTokenBudget(
    lines.join("\n"),
    tokenBudget,
    "\n... [older turns omitted from digest] ...\n",
  );
}
