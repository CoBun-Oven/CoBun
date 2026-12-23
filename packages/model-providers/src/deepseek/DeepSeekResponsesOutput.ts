import { ProviderError } from "../transport/ProviderErrors.js";

const MAX_OUTPUT_ITEMS = 10_000;
const MAX_CONTENT_PARTS = 40_000;

type OutputKind = "message" | "reasoning";
type DisplayType = "text_delta" | "thinking_delta";
interface DisplayPart {
  type?: DisplayType;
  text: string;
  sent: number;
  complete: boolean;
}
export interface ResponsesItemSlot {
  id?: string;
  index?: number;
  kind?: string;
  parts: Map<number, DisplayPart>;
  nextPart: number;
  complete: boolean;
}
interface OutputContent {
  type: string;
  text?: string;
  refusal?: string;
}
interface OutputItem {
  id?: string;
  type: string;
  content?: string | OutputContent[];
  summary?: Array<{ type?: string; text?: string }>;
}
interface DisplayDelta {
  type: DisplayType;
  text: string;
}

/** Projects indexed Responses output onto the append-only model event channels. */
export class DeepSeekResponsesOutput {
  private readonly items = new Set<ResponsesItemSlot>();
  private readonly byIndex = new Map<number, ResponsesItemSlot>();
  private readonly byId = new Map<string, ResponsesItemSlot>();
  private readonly shown: Record<DisplayType, string[]> = { text_delta: [], thinking_delta: [] };
  private nextItem = 0;
  private partCount = 0;

  public item(index: number | undefined, id?: string, kind?: string): ResponsesItemSlot {
    if (index === undefined && !id) throw malformed("Output event omitted its item index and ID.");
    const indexed = index === undefined ? undefined : this.byIndex.get(index);
    const named = id ? this.byId.get(id) : undefined;
    if (indexed && named && indexed !== named) throw malformed("Output item aliases conflict.");
    let item = indexed ?? named;
    if (!item) {
      if (this.items.size >= MAX_OUTPUT_ITEMS) throw malformed("Too many output items.");
      item = { parts: new Map(), nextPart: 0, complete: false };
      this.items.add(item);
    }
    if (
      (id && item.id && id !== item.id)
      || (index !== undefined && item.index !== undefined && index !== item.index)
      || (kind && item.kind && kind !== item.kind)
    ) throw malformed("An output item changed its identity or type.");
    if (index !== undefined) {
      item.index = index;
      this.byIndex.set(index, item);
    }
    if (id) {
      item.id = id;
      this.byId.set(id, item);
    }
    if (kind) item.kind = kind;
    return item;
  }

  public delta(item: ResponsesItemSlot, index: number, type: DisplayType, text: string): void {
    const part = this.part(item, index);
    if (item.complete || part.complete || (part.type && part.type !== type)) {
      throw malformed("An output delta arrived after its part was finalized or changed type.");
    }
    part.type = type;
    part.text += text;
  }

  public completePart(
    item: ResponsesItemSlot,
    index: number,
    type: DisplayType | undefined,
    text: string,
  ): void {
    if (item.complete && !item.parts.has(index))
      throw malformed("A finalized item added a content part.");
    const part = this.part(item, index);
    if (
      (part.type && type !== part.type)
      || (part.complete ? part.text !== text : !text.startsWith(part.text))
    ) throw malformed("Final content contradicts its streamed output.");
    part.type = type;
    part.text = text;
    part.complete = true;
  }

  public completeItem(item: ResponsesItemSlot, output: OutputItem): void {
    const parts = displayParts(output);
    for (const [index, part] of item.parts) {
      if (index >= parts.length && part.text)
        throw malformed("Final item omitted streamed content.");
    }
    for (const [index, part] of parts.entries()) {
      this.completePart(item, index, part?.type, part?.text ?? "");
    }
    item.complete = true;
  }

  public *drain(): Generator<DisplayDelta> {
    for (;;) {
      const item = this.byIndex.get(this.nextItem);
      if (!item) return;
      const part = item.parts.get(item.nextPart);
      if (part) {
        if (part.type && part.sent < part.text.length) {
          const text = part.text.slice(part.sent);
          part.sent = part.text.length;
          this.shown[part.type].push(text);
          yield { type: part.type, text };
        }
        if (!part.complete) return;
        item.nextPart++;
      } else {
        if (!item.complete) return;
        this.nextItem++;
      }
    }
  }

  /** Validate the terminal snapshot before publishing any buffered text or tool proposals. */
  public validateTerminal(output: OutputItem[]): void {
    const retained = new Set<ResponsesItemSlot>();
    for (const [index, final] of output.entries()) {
      const item = this.item(index, final.id, final.type);
      this.completeItem(item, final);
      retained.add(item);
    }
    for (const item of this.items) {
      if (!retained.has(item) && [...item.parts.values()].some(part => part.text)) {
        throw malformed("The terminal response omitted a streamed output item.");
      }
    }
  }

  public terminalDeltas(output: OutputItem[], strict: boolean): DisplayDelta[] {
    const final: Record<DisplayType, string[]> = { text_delta: [], thinking_delta: [] };
    for (const item of output) {
      for (const part of displayParts(item)) {
        if (part) final[part.type].push(part.text);
      }
    }
    const suffixes: DisplayDelta[] = [];
    for (const type of ["thinking_delta", "text_delta"] as const) {
      const complete = final[type].join("");
      const prefix = this.shown[type].join("");
      if (!complete.startsWith(prefix)) {
        if (strict)
          throw malformed("The terminal response contradicts the delivered output order.");
        continue;
      }
      const text = complete.slice(prefix.length);
      if (text) suffixes.push({ type, text });
    }
    return suffixes;
  }

  private part(item: ResponsesItemSlot, index: number): DisplayPart {
    const existing = item.parts.get(index);
    if (existing) return existing;
    if (++this.partCount > MAX_CONTENT_PARTS) throw malformed("Too many output content parts.");
    const part = { text: "", sent: 0, complete: false };
    item.parts.set(index, part);
    return part;
  }
}

export function responsesDisplayPart(
  kind: OutputKind,
  content: OutputContent,
): DisplayDelta | undefined {
  if (
    kind === "reasoning" && (content.type === "reasoning_text" || content.type === "summary_text")
  ) {
    return { type: "thinking_delta", text: content.text ?? "" };
  }
  if (kind === "message" && (content.type === "output_text" || content.type === "refusal")) {
    return { type: "text_delta", text: content.text ?? content.refusal ?? "" };
  }
  return undefined;
}

function displayParts(item: OutputItem): Array<DisplayDelta | undefined> {
  if (item.type !== "message" && item.type !== "reasoning") return [];
  const kind = item.type;
  if (kind === "reasoning" && item.summary?.some(part => part.type === "summary_text")) {
    return item.summary.map(part =>
      part.type === "summary_text" ? { type: "thinking_delta", text: part.text ?? "" } : undefined
    );
  }
  if (typeof item.content === "string") {
    return [{ type: kind === "message" ? "text_delta" : "thinking_delta", text: item.content }];
  }
  return (item.content ?? []).map(part => responsesDisplayPart(kind, part));
}

function malformed(message: string): ProviderError {
  return new ProviderError("MALFORMED_RESPONSE", "DeepSeek Responses: " + message);
}
