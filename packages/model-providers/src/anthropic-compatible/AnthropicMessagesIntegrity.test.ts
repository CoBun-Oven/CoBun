import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import type { ModelEvent } from "../types.js";
import { AnthropicCompatibleProvider } from "./AnthropicCompatibleProvider.js";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

async function run(frames: unknown[], streaming = true): Promise<ModelEvent[]> {
  const payload = streaming
    ? new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(""))
    : Response.json(frames[0]);
  global.fetch = vi.fn().mockResolvedValue(payload);
  const provider = new AnthropicCompatibleProvider("fixture", "https://gateway.example", {
    disablePreheat: true,
    maxRetries: 0,
  });
  const events: ModelEvent[] = [];
  for await (
    const event of provider.chat({ model: "compatible-model", messages: [], stream: streaming })
  ) {
    events.push(event);
  }
  return events;
}

const start = {
  type: "message_start",
  message: { id: "original", usage: { input_tokens: 8, output_tokens: 0 } },
};
const tool = (id: string) => ({
  type: "content_block_start",
  index: 0,
  content_block: { type: "tool_use", id, name: "read_file", input: {} },
});
const toolEnd = { type: "content_block_stop", index: 0 };
const finish = (reason: string, output_tokens = 3) => ({
  type: "message_delta",
  delta: { stop_reason: reason },
  usage: { output_tokens },
});
const stop = { type: "message_stop" };

describe("Anthropic Messages response integrity", () => {
  it("rejects reuse of a closed content block index and retains final usage", async () => {
    const events = await run([
      start,
      tool("first"),
      toolEnd,
      tool("second"),
      toolEnd,
      finish("tool_use"),
      stop,
    ]);
    expect(events.some(event => event.type === "tool_call" || event.type === "done")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "error", error: { code: "MALFORMED_RESPONSE" } });
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 8, outputTokens: 3 },
    }]);
  });

  it("keeps a settled tool private until the message stop even at a gateway", async () => {
    const events = await run([start, tool("first"), toolEnd, finish("tool_use")]);
    expect(events.some(event => event.type === "tool_call" || event.type === "done")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "error", error: { delivery: "uncertain" } });
  });

  it("rejects a second message start without attributing its usage to the first", async () => {
    const events = await run([
      start,
      tool("first"),
      toolEnd,
      {
        type: "message_start",
        message: { id: "foreign", usage: { input_tokens: 99, output_tokens: 99 } },
      },
      finish("tool_use", 101),
      stop,
    ]);
    expect(events.some(event => event.type === "tool_call" || event.type === "done")).toBe(false);
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 8, outputTokens: 0, incomplete: true },
    }]);
  });

  it("retains block starts and emits text in block order", async () => {
    const events = await run([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "first" } },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: " second" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " block" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " block" } },
      toolEnd,
      { type: "content_block_stop", index: 1 },
      finish("end_turn"),
      stop,
    ]);
    expect(events.filter(event => event.type === "text_delta").map(event => event.text).join(""))
      .toBe("first block second block");
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("accepts the last cumulative usage through message_stop", async () => {
    const events = await run([
      start,
      tool("first"),
      toolEnd,
      finish("tool_use"),
      finish("tool_use", 5),
      stop,
    ]);
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 8, outputTokens: 5 },
    }]);
  });

  it("keeps independently signed blocks and ignores opaque server content", async () => {
    const events = await run([
      start,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "first" },
      },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "thinking", thinking: "second" },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "signature_delta", signature: "s2" },
      },
      { type: "content_block_stop", index: 1 },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "s1" },
      },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 2, content_block: { type: "web_fetch_tool_result" } },
      { type: "content_block_stop", index: 2 },
      finish("end_turn"),
      stop,
    ]);
    expect(events.filter(event => event.type === "thinking_delta")).toEqual([
      { type: "thinking_delta", text: "first", blockIndex: 0 },
      { type: "thinking_delta", text: "", signature: "s1", blockIndex: 0 },
      { type: "thinking_delta", text: "second", blockIndex: 1 },
      { type: "thinking_delta", text: "", signature: "s2", blockIndex: 1 },
    ]);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("keeps billing evidence when non-stream content is malformed", async () => {
    const events = await run([{
      id: "reply",
      usage: { input_tokens: 8, output_tokens: 3 },
      content: [{ type: "tool_use", id: "bad", input: {} }],
      stop_reason: "tool_use",
    }], false);
    expect(events.map(event => event.type)).toEqual(["usage", "error"]);
    expect(events[0]).toMatchObject({ final: true, usage: { inputTokens: 8, outputTokens: 3 } });
  });

  it("recognizes untyped upstream errors and preserves the provisional receipt", async () => {
    const events = await run([start, { error: { message: "upstream overloaded" } }]);
    expect(events.map(event => event.type)).toEqual(["usage", "error"]);
    expect(events[0]).toMatchObject({ usage: { incomplete: true, inputTokens: 8 } });
    expect(events[1]).toMatchObject({
      error: { message: "Anthropic API error: upstream overloaded" },
    });
  });

  it("emits encrypted thinking only after Anthropic commits the whole response", async () => {
    const encrypted = { type: "redacted_thinking", data: "fixture:+/\u0000==" };
    const blockStart = { type: "content_block_start", index: 0, content_block: encrypted };
    const completed = await run([start, blockStart, toolEnd, finish("end_turn"), stop]);
    expect(completed).toContainEqual({ ...encrypted, blockIndex: 0 });
    const interrupted = await run([start, blockStart, toolEnd]);
    expect(interrupted.some(event => event.type === "redacted_thinking")).toBe(false);
    const nonstream = await run([{ content: [encrypted], stop_reason: "end_turn" }], false);
    expect(nonstream).toContainEqual({ ...encrypted, blockIndex: 0 });
  });

  it("retains the bill but rejects incomplete redacted thinking and tool output together", async () => {
    const pending = {
      type: "content_block_start",
      index: 2,
      content_block: { type: "redacted_thinking", data: "opaque" },
    };
    const events = await run([start, tool("first"), toolEnd, pending, finish("tool_use"), stop]);
    expect(events.map(event => event.type)).toEqual(["usage", "error"]);
    expect(events[0]).toMatchObject({ usage: { inputTokens: 8, outputTokens: 3 } });
  });
});
