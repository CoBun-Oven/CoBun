import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { MAX_TOOL_ARGUMENT_CHARS, validateCompleteToolCallBatch } from "../ToolArguments.js";
import type { CoBunToolCall, ModelEvent } from "../types.js";

const ContentBlockType = z.object({ type: z.string() });
const TextBlock = z.object({ type: z.literal("text"), text: z.string() });
const ThinkingBlock = z.object({
  type: z.literal("thinking"),
  thinking: z.string(),
  signature: z.string().optional(),
});
const RedactedThinkingBlock = z.object({
  type: z.literal("redacted_thinking"),
  data: z.string().min(1),
});
const ToolBlock = z.object({
  type: z.literal("tool_use"),
  id: z.string().min(1),
  name: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
});

export function readAnthropicContentBlock(value: unknown) {
  switch (ContentBlockType.parse(value).type) {
    case "text":
      return TextBlock.parse(value);
    case "thinking":
      return ThinkingBlock.parse(value);
    case "redacted_thinking":
      return RedactedThinkingBlock.parse(value);
    case "tool_use":
      return ToolBlock.parse(value);
    default:
      return { type: "opaque" } as const;
  }
}

const Delta = z.object({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  signature: z.string().optional(),
  partial_json: z.string().optional(),
});

type ContentEvent = Extract<ModelEvent, { type: "text_delta" | "thinking_delta" }>;
type ToolEvent = Extract<ModelEvent, { type: "tool_call" }>;
type ReplayEvent = Extract<ModelEvent, { type: "redacted_thinking" }>;
type BlockKind = ReturnType<typeof readAnthropicContentBlock>["type"];

interface StreamBlock {
  kind: BlockKind;
  implicit: boolean;
  closed: boolean;
  pending: ContentEvent[];
  signature?: string;
  tool?: {
    call: CoBunToolCall;
    initialInput: Record<string, unknown>;
  };
}

const MAX_BLOCKS = 10_000;
const MAX_TOOLS = 1_000;

/** Correlate every SSE fragment with its block and release content in provider index order. */
export class AnthropicMessageBlocks {
  private readonly blocks = new Map<number, StreamBlock>();
  private readonly replay = new Map<number, ReplayEvent>();
  private nextIndex = 0;
  private toolCount = 0;
  private framed = false;

  get hasTools(): boolean {
    return this.toolCount > 0;
  }

  get hasReplay(): boolean {
    return this.replay.size > 0;
  }

  get hasOutput(): boolean {
    return this.hasTools || this.blocks.size > 0;
  }

  start(index: number | undefined, value: unknown): ContentEvent[] {
    this.framed = true;
    if (index === undefined || this.blocks.has(index) || this.blocks.size >= MAX_BLOCKS)
      throw new Error("Anthropic returned an invalid or repeated content block index.");
    const block = readAnthropicContentBlock(value);
    const slot: StreamBlock = { kind: block.type, closed: false, implicit: false, pending: [] };
    if (block.type === "tool_use") {
      if (this.toolCount >= MAX_TOOLS) throw new Error("Anthropic returned too many tool calls.");
      slot.tool = {
        call: { id: block.id, name: block.name, arguments: "" },
        initialInput: block.input,
      };
      this.toolCount++;
    } else if (block.type === "text" && block.text) {
      slot.pending.push({ type: "text_delta", text: block.text, blockIndex: index });
    } else if (block.type === "thinking") {
      if (block.thinking)
        slot.pending.push({ type: "thinking_delta", text: block.thinking, blockIndex: index });
      slot.signature = block.signature;
    } else if (block.type === "redacted_thinking") {
      this.replay.set(index, { ...block, blockIndex: index });
    }
    this.blocks.set(index, slot);
    return this.drain();
  }

  delta(index: number | undefined, value: unknown): ContentEvent[] {
    const delta = Delta.parse(value);
    // Older gateways sometimes deliver plain text or thinking deltas without any block frames.
    if (!this.framed) index ??= 0;
    if (index === undefined) throw new Error("Anthropic content delta has no block index.");
    let slot = this.blocks.get(index);
    if (!slot && !this.framed && this.blocks.size === 0) {
      if (delta.type === "text_delta" || delta.type === "thinking_delta") {
        slot = {
          kind: delta.type === "text_delta" ? "text" : "thinking",
          closed: false,
          implicit: true,
          pending: [],
        };
        this.blocks.set(index, slot);
        this.nextIndex = index;
      }
    }
    if (!slot || slot.closed) throw new Error("Anthropic delta did not match an open block.");
    if (slot.kind === "opaque") return [];
    const blockIndex = slot.implicit ? undefined : index;
    switch (delta.type) {
      case "text_delta":
        if (slot.kind !== "text" || delta.text === undefined) break;
        if (delta.text) slot.pending.push({ type: "text_delta", text: delta.text, blockIndex });
        return this.drain();
      case "thinking_delta":
        if (slot.kind !== "thinking" || delta.thinking === undefined) break;
        if (delta.thinking)
          slot.pending.push({ type: "thinking_delta", text: delta.thinking, blockIndex });
        return this.drain();
      case "signature_delta":
        if (slot.kind !== "thinking" || slot.implicit || delta.signature === undefined) break;
        slot.signature = (slot.signature ?? "") + delta.signature;
        return [];
      case "input_json_delta":
        if (!slot.tool || delta.partial_json === undefined) break;
        slot.tool.call.arguments += delta.partial_json;
        if (slot.tool.call.arguments.length > MAX_TOOL_ARGUMENT_CHARS)
          throw new Error("Anthropic returned oversized JSON tool arguments.");
        return [];
      default:
        return [];
    }
    throw new Error("Anthropic delta did not match the declared block type.");
  }

  stop(index: number | undefined): ContentEvent[] {
    this.framed = true;
    const slot = index === undefined ? undefined : this.blocks.get(index);
    if (index === undefined || !slot || slot.closed)
      throw new Error("Anthropic block stop did not match an open block.");
    slot.closed = true;
    if (slot.signature)
      slot.pending.push({
        type: "thinking_delta",
        text: "",
        signature: slot.signature,
        blockIndex: index,
      });
    return this.drain();
  }

  finish(): ContentEvent[] {
    const ordered = [...this.blocks].sort(([left], [right]) => left - right);
    if (ordered.some(([, block]) => !block.closed && !block.implicit))
      throw new Error("Anthropic stream ended with an incomplete content block.");
    return ordered.flatMap(([, block]) => block.pending.splice(0));
  }

  /** Replay data is meaningful only after the assistant response is complete. */
  replayBlocks(): ReplayEvent[] {
    return [...this.replay.values()].sort((left, right) => left.blockIndex - right.blockIndex);
  }

  /** Validate the complete batch before exposing any tool proposal to the caller. */
  tools(): ToolEvent[] {
    const events: ToolEvent[] = [];
    for (const [blockIndex, block] of this.blocks) {
      if (!block.tool) continue;
      const { call, initialInput } = block.tool;
      if (!call.arguments) call.arguments = JSON.stringify(initialInput);
      else if (Object.keys(initialInput).length) {
        const initial: unknown = JSON.parse(JSON.stringify(initialInput));
        const fragments: unknown = JSON.parse(call.arguments);
        if (!isDeepStrictEqual(fragments, initial))
          throw new Error("Anthropic returned conflicting tool arguments for the same block.");
      }
      events.push({ type: "tool_call", toolCall: call, blockIndex });
    }
    validateCompleteToolCallBatch(events.map(({ toolCall }) => toolCall));
    return events.sort((left, right) => (left.blockIndex ?? 0) - (right.blockIndex ?? 0));
  }

  private drain(): ContentEvent[] {
    const events: ContentEvent[] = [];
    for (let slot = this.blocks.get(this.nextIndex); slot; slot = this.blocks.get(this.nextIndex)) {
      for (const event of slot.pending) events.push(event);
      slot.pending.length = 0;
      if (!slot.closed) break;
      this.nextIndex++;
    }
    return events;
  }
}
