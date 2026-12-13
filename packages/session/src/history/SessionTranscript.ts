import type { StoredHistoryMessage } from "../types.js";

type StoredBlock = StoredHistoryMessage["content"][number];
type TranscriptBlock =
  | Exclude<StoredBlock, { type: "image" | "redacted_thinking" }>
  | Omit<Extract<StoredBlock, { type: "image" }>, "data">;
export type TranscriptMessage = Omit<StoredHistoryMessage, "content"> & {
  content: TranscriptBlock[];
};
/** Remove encrypted provider replay blocks from public transcript and diagnostic views. */
export function omitRedactedThinking<Block extends { type: string }>(
  content: readonly Block[],
): Exclude<Block, { type: "redacted_thinking" }>[] {
  return content.filter(
    (block): block is Exclude<Block, { type: "redacted_thinking" }> =>
      block.type !== "redacted_thinking",
  );
}

/** Project display metadata while preserving the original stored turn for model input. */
export function transcriptMessage(message: StoredHistoryMessage): TranscriptMessage {
  return {
    ...message,
    content: omitRedactedThinking(message.content).map(block =>
      block.type === "image"
        ? { type: block.type, name: block.name, mediaType: block.mediaType }
        : block
    ),
  };
}
