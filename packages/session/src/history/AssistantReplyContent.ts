type TextBlock = { type: "text"; text: string };
type ThinkingBlock = { type: "thinking"; text: string; signature?: string };
type ReplyBlock = TextBlock | ThinkingBlock;

interface ReplyFragment {
  type: "text_delta" | "thinking_delta";
  text: string;
  signature?: string;
  blockIndex?: number;
}

/** Assemble provider blocks identically during live delivery and journal recovery. */
export class AssistantReplyContent {
  private readonly text: TextBlock = { type: "text", text: "" };
  private readonly thinking: ThinkingBlock = { type: "thinking", text: "" };
  private readonly indexed = new Map<number, ReplyBlock>();

  append({ type, text, signature, blockIndex }: ReplyFragment): void {
    if (!text && !signature) return;
    const kind = type === "thinking_delta" ? "thinking" : "text";
    let block: ReplyBlock = kind === "thinking" ? this.thinking : this.text;
    if (blockIndex !== undefined) {
      const existing = this.indexed.get(blockIndex);
      if (existing && existing.type !== kind) throw Error("Assistant reply block changed type.");
      block = existing ?? { type: kind, text: "" };
      this.indexed.set(blockIndex, block);
    }
    block.text += text;
    if (block.type === "thinking" && signature)
      block.signature = (block.signature ?? "") + signature;
  }

  /** Unindexed adapters retain their established thinking-then-text projection. */
  entries(): Array<{ block: ReplyBlock; blockIndex?: number }> {
    const indexed = [...this.indexed]
      .sort(([left], [right]) => left - right)
      .map(([blockIndex, block]) => ({ block, blockIndex }));
    return [
      ...[this.thinking, this.text].filter(block => block.text).map(block => ({ block })),
      ...indexed.filter(({ block }) =>
        block.text || (block.type === "thinking" && block.signature)
      ),
    ];
  }
}
