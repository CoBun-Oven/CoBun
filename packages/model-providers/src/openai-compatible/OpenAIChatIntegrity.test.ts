import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import type { ModelEvent } from "../types.js";
import { OpenAICompatibleProvider } from "./OpenAICompatibleProvider.js";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

async function streamFrames(frames: unknown[], terminated = true): Promise<ModelEvent[]> {
  const body = frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("")
    + (terminated ? "data: [DONE]\n\n" : "");
  global.fetch = vi.fn().mockResolvedValue(new Response(body));
  return collect(true);
}

async function collect(stream: boolean): Promise<ModelEvent[]> {
  const provider = new OpenAICompatibleProvider("fixture", "https://api.deepseek.com", {
    disablePreheat: true,
    maxRetries: 0,
    deepSeekApiFormat: "chat-completions",
  });
  const events: ModelEvent[] = [];
  for await (const event of provider.chat({ model: "deepseek-flash", messages: [], stream })) {
    events.push(event);
  }
  return events;
}

describe("OpenAI-compatible Chat Completions integrity", () => {
  it("delivers only choice zero when candidate chunks alternate and reorder", async () => {
    const events = await streamFrames([
      {
        id: "chat",
        choices: [
          { index: 1, delta: { content: "discarded" } },
          { index: 0, delta: { content: "primary" } },
        ],
      },
      {
        id: "chat",
        choices: [{
          index: 1,
          finish_reason: "tool_calls",
          delta: {
            tool_calls: [{
              index: 0,
              id: "alternate-tool",
              function: { name: "read_file", arguments: "{}" },
            }],
          },
        }],
      },
      {
        id: "chat",
        choices: [{ index: 0, delta: { content: " continues" }, finish_reason: "stop" }],
      },
      { id: "chat", choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } },
    ]);
    expect(events.filter(event => event.type === "text_delta").map(event => event.text).join(""))
      .toBe("primary continues");
    expect(events.some(event => event.type === "tool_call")).toBe(false);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it.each(["id", "name"] as const)(
    "rejects a changed tool %s but keeps usage arriving after the conflict",
    async (changed) => {
      const events = await streamFrames([
        {
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                id: "first",
                function: { name: "read_file", arguments: "{" },
              }],
            },
          }],
        },
        {
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                id: changed === "id" ? "second" : "first",
                function: { name: changed === "name" ? "list_files" : "read_file", arguments: "}" },
              }],
            },
            finish_reason: "tool_calls",
          }],
        },
        { choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } },
      ]);
      expect(events.at(-1)).toMatchObject({
        type: "error",
        error: { code: "MALFORMED_RESPONSE", delivery: "uncertain", partialOutput: true },
      });
      expect(events.filter(event => event.type === "usage")).toMatchObject([{
        final: true,
        usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
      }]);
      expect(events.some(event => event.type === "tool_call" || event.type === "done")).toBe(false);
    },
  );

  it("releases tools in index order even when higher indexes arrive first", async () => {
    const events = await streamFrames([
      {
        choices: [{
          delta: {
            tool_calls: [{ index: 1, id: "b", function: { name: "read_file", arguments: "{}" } }],
          },
        }],
      },
      {
        choices: [{
          delta: {
            tool_calls: [{ index: 0, id: "a", function: { name: "read_file", arguments: "{}" } }],
          },
        }],
      },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ]);
    expect(events.filter(event => event.type === "tool_call").map(event => event.toolCall.id))
      .toEqual(["a", "b"]);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("rejects foreign response chunks and preserves only the original usage", async () => {
    const events = await streamFrames([
      {
        id: "original",
        choices: [{ index: 0, delta: { content: "primary" }, finish_reason: "stop" }],
      },
      { id: "foreign", choices: [], usage: { prompt_tokens: "foreign-invalid-usage" } },
      { id: "original", choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } },
    ]);
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 3, outputTokens: 4 },
    }]);
    expect(events.at(-1)).toMatchObject({ type: "error", error: { code: "MALFORMED_RESPONSE" } });
  });

  it("rejects an indexless fallback after seeing an alternate choice", async () => {
    const events = await streamFrames([
      { choices: [{ index: 1, delta: { content: "alternate" } }] },
      { choices: [{ delta: { content: "ambiguous" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } },
    ]);
    expect(events.some(event => event.type === "text_delta" || event.type === "done")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "error", error: { code: "MALFORMED_RESPONSE" } });
  });

  it("lets the usage after the finish reason supersede an early usage-only preview", async () => {
    const events = await streamFrames([
      { choices: [{ delta: { content: "partial" } }] },
      { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
      { choices: [{ finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 3 } },
    ]);
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 5, outputTokens: 3 },
    }]);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("waits for request-level usage while an observed alternative is still streaming", async () => {
    const events = await streamFrames([
      { choices: [{ index: 1, delta: { content: "alternate" } }] },
      { choices: [{ index: 0, delta: { content: "selected" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 1 } },
      { choices: [{ index: 1, delta: { content: " continues" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 4 } },
    ]);
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 5, outputTokens: 4 },
    }]);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("marks an early usage-only preview as incomplete when transport closes before finishing", async () => {
    const events = await streamFrames([
      { choices: [{ delta: { content: "partial" } }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 3 } },
    ], false);
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 5, outputTokens: 3, incomplete: true },
    }]);
    expect(events.at(-1)).toMatchObject({ type: "error" });
  });

  it("selects index zero of a non-stream response even if an alternative is malformed", async () => {
    global.fetch = vi.fn().mockResolvedValue(Response.json({
      choices: [
        { index: 1, message: null, finish_reason: "stop" },
        { index: 0, message: { content: "primary" }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 6, completion_tokens: 2 },
    }));
    const events = await collect(false);
    expect(events.filter(event => event.type === "text_delta")).toEqual([{
      type: "text_delta",
      text: "primary",
    }]);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("preserves a non-stream usage receipt when the selected message is malformed", async () => {
    global.fetch = vi.fn().mockResolvedValue(Response.json({
      choices: [{ index: 0, message: { content: false } }],
      usage: { prompt_tokens: 6, completion_tokens: 2 },
    }));
    const events = await collect(false);
    expect(events.at(-1)).toMatchObject({ type: "error", error: { code: "MALFORMED_RESPONSE" } });
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 6, outputTokens: 2 },
    }]);
  });
});
