import type { CoBunMessage } from "@cobun-oven/model-providers";
import { estimateTokenCount, truncateTextToTokenBudget } from "@cobun-oven/shared";
import { isVolatileContextMessage, isVolatileTaskStateBlock } from "../MessageBuilder.js";
import { indexToolResults, isReadTool, toolOutcome } from "./ToolEvidence.js";
import { compactHeadTail } from "./Summary.js";

/** Mask older observations without touching the active model's reasoning chain. */
export function reduceOlderMessages(
  history: CoBunMessage[],
  compactBoundary: number,
  thinkingStripLimit: number,
) {
  const { calls, superseded } = indexToolResults(history);
  let strippedThinkingBlocks = 0;
  let deduplicatedReads = 0;
  let truncatedToolResults = 0;

  for (let index = 0; index < compactBoundary; index++) {
    const message = history[index];
    if (index < thinkingStripLimit && message.role === "assistant") {
      const nextContent = message.content.filter(
        (block) => block.type !== "thinking" && block.type !== "redacted_thinking",
      );
      const removed = message.content.length - nextContent.length;
      if (nextContent.length > 0 && removed > 0) {
        message.content = nextContent;
        strippedThinkingBlocks += removed;
      }
    }

    for (const block of message.content) {
      if (block.type === "tool_result") {
        const call = calls.get(block.toolResult);
        const content = block.toolResult.content;
        if (
          toolOutcome(block.toolResult) === "ok"
          && call?.filePath
          && isReadTool(call.name)
          && superseded.has(block.toolResult)
          && content.length > 200
        ) {
          block.toolResult.content =
            `[Superseded observation: ${call.name}(${call.filePath}) — file was later re-read or modified; ${content.length} chars omitted]`;
          deduplicatedReads++;
          truncatedToolResults++;
          continue;
        }
        if (toolOutcome(block.toolResult) !== "ok") {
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

  return { strippedThinkingBlocks, deduplicatedReads, truncatedToolResults };
}
export function truncateVolatileContextToBudget(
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

export function truncateToolResultsToBudget(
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
    if (toolOutcome(result) !== "ok") {
      const charBudget = Math.max(300, target * 3);
      const headChars = Math.floor(charBudget * 0.3);
      const tailChars = Math.floor(charBudget * 0.7);
      const compacted = compactHeadTail(
        result.content,
        headChars,
        tailChars,
        "\n... [tool error compacted; head & tail preserved] ...\n",
      );
      result.content =
        estimateTokenCount(compacted) <= target && compacted.length < result.content.length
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
