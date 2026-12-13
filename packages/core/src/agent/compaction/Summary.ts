import type { CoBunMessage } from "@cobun-oven/model-providers";
import {
  toolOutcome,
  extractCompactionArtifacts,
  formatCompactionArtifacts,
} from "./ToolEvidence.js";
import { isVolatileContextMessage, isVolatileTaskStateBlock } from "../MessageBuilder.js";
import { redactSecrets } from "@cobun-oven/shared";
export function isCompactionSummaryMessage(message: CoBunMessage): boolean {
  return message.metadata?.kind === "history_compaction_summary";
}

export function compactHeadTail(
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

export function extractPreviousSummary(dropped: readonly CoBunMessage[]): {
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

export function stripArtifactSection(summaryText: string): string {
  return summaryText
    .replace(
      /\n?\[Compacted Artifacts\][\s\S]*?(?=\nRely on recent turns for exact current instructions\.|$)/,
      "",
    )
    .trim();
}

export function compactionSummaryContent(message: CoBunMessage): CoBunMessage["content"] {
  if (!isVolatileContextMessage(message)) return message.content;
  return message.content.filter((_, index) => !isVolatileTaskStateBlock(message, index));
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
    const text = compactionSummaryContent(message)
      .map((block) => {
        if (block.type === "text") return block.text;
        if (block.type === "tool_call")
          return `tool_call:${block.toolCall.name}`;
        if (block.type === "tool_result") {
          return `tool_result:${block.toolResult.name}:${toolOutcome(block.toolResult)}`;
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
  return redactSecrets(lines.join("\n"));
}
