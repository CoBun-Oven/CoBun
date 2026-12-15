import { z } from "zod";
import { AnthropicProvider, type ModelProvider } from "@cobun-oven/model-providers";
import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { runChatTurn } from "./index.js";

describe("portable Chat runtime", () => {
  it("streams an answer after a host-provided tool without a project or filesystem", async () => {
    const calls: string[] = [];
    const provider: Pick<ModelProvider, "chat"> = {
      async *chat(input) {
        expect(input.tools?.[0]?.name).toBe("lookup");
        if (input.messages.at(-1)?.role === "tool") {
          expect(input.messages.at(-1)?.content[0]).toMatchObject({
            toolResult: { content: "result for buns", isError: false },
          });
          yield { type: "text_delta", text: "Found it." };
        } else {
          yield {
            type: "tool_call",
            toolCall: { id: "lookup-1", name: "lookup", arguments: '{"query":"buns"}' },
          };
        }
        yield { type: "done" };
      },
    };
    const text: string[] = [];
    await runChatTurn({
      provider,
      model: "test",
      history: [],
      signal: new AbortController().signal,
      onText: chunk => text.push(chunk),
      tools: [{
        definition: {
          name: "lookup",
          description: "Look up a record",
          inputSchema: z.object({ query: z.string() }),
        },
        execute: async (input) => {
          const query = (input as { query: string }).query;
          calls.push(query);
          return "result for " + query;
        },
      }],
    });
    expect(text).toEqual(["Found it."]);
    expect(calls).toEqual(["buns"]);
  });

  it("forwards bounded error messages from failing host tools", async () => {
    const provider: Pick<ModelProvider, "chat"> = {
      async *chat(input) {
        if (input.messages.at(-1)?.role === "tool") {
          expect(input.messages.at(-1)?.content[0]).toMatchObject({
            toolResult: {
              content: "DeepSeek search failed (HTTP 429).",
              isError: true,
            },
          });
          yield { type: "text_delta", text: "Handled error." };
        } else {
          yield {
            type: "tool_call",
            toolCall: { id: "search-1", name: "web_search", arguments: '{"query":"news"}' },
          };
        }
        yield { type: "done" };
      },
    };
    const text: string[] = [];
    await runChatTurn({
      provider,
      model: "test",
      history: [],
      signal: new AbortController().signal,
      onText: chunk => text.push(chunk),
      tools: [{
        definition: {
          name: "web_search",
          description: "Search the web",
          inputSchema: z.object({ query: z.string() }),
        },
        execute: async () => {
          throw new Error("DeepSeek search failed (HTTP 429).");
        },
      }],
    });
    expect(text).toEqual(["Handled error."]);
  });

  it("stops emitting text when the host cancels a turn", async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    await expect(runChatTurn({
      provider: {
        async *chat() {
          yield { type: "text_delta", text: "First." };
          yield { type: "text_delta", text: "Second." };
          yield { type: "done" };
        },
      },
      model: "test",
      history: [],
      signal: controller.signal,
      onText(text) {
        seen.push(text);
        controller.abort();
      },
    })).rejects.toThrow();
    expect(seen).toEqual(["First."]);
  });

  it("forwards userId and promptCacheKey to the provider for KV cache routing", async () => {
    let observedUserId: string | undefined;
    let observedCacheKey: string | undefined;
    await runChatTurn({
      provider: {
        async *chat(input) {
          observedUserId = input.userId;
          observedCacheKey = input.promptCacheKey;
          yield { type: "text_delta", text: "ok" };
          yield { type: "done" };
        },
      },
      model: "test",
      history: [],
      signal: new AbortController().signal,
      userId: "cobun-chat-user-1",
      promptCacheKey: "cobun:chat:session-1",
      onText: () => {},
    });
    expect(observedUserId).toBe("cobun-chat-user-1");
    expect(observedCacheKey).toBe("cobun:chat:session-1");
  });

  it("emits onToolStart and onToolEnd lifecycle callbacks for host tools", async () => {
    const started: string[] = [];
    const ended: Array<{ name: string; ok: boolean; content: string }> = [];
    await runChatTurn({
      provider: {
        async *chat(input) {
          if (input.messages.at(-1)?.role === "tool") {
            yield { type: "text_delta", text: "Done." };
          } else {
            yield {
              type: "tool_call",
              toolCall: { id: "t-1", name: "web_search", arguments: '{"query":"cobun"}' },
            };
          }
          yield { type: "done" };
        },
      },
      model: "test",
      history: [],
      signal: new AbortController().signal,
      tools: [{
        definition: {
          name: "web_search",
          description: "Search",
          inputSchema: z.object({ query: z.string() }),
        },
        execute: async () => "search results",
      }],
      onText: () => {},
      onToolStart: (call) => started.push(`${call.id}:${call.name}`),
      onToolEnd: (call, result) =>
        ended.push({ name: call.name, ok: result.ok, content: result.content }),
    });
    expect(started).toEqual(["t-1:web_search"]);
    expect(ended).toEqual([{ name: "web_search", ok: true, content: "search results" }]);
  });
});

it("propagates a cancellation received while the model closes its stream", async () => {
  const controller = new AbortController();
  await expect(runChatTurn({
    provider: {
      async *chat() {
        yield { type: "done" };
        controller.abort(new Error("canceled during stream close"));
      },
    },
    model: "fixture",
    history: [],
    signal: controller.signal,
    onText: () => {},
  })).rejects.toThrow("canceled during stream close");
});

it("preserves reasoning and signatures on tool continuation and reports each receipt once", async () => {
  const visible: string[] = [];
  const usage: number[] = [];
  await runChatTurn({
    model: "fixture",
    history: [],
    signal: new AbortController().signal,
    onText: text => visible.push(text),
    onToolRound() {
      expect(visible).toEqual(["Looking."]);
      visible.length = 0;
    },
    onUsage: receipt => usage.push(receipt.totalTokens),
    tools: [{
      definition: { name: "lookup", description: "Read a label", inputSchema: z.object({}) },
      execute: async () => "value",
    }],
    provider: {
      async *chat(input) {
        if (input.messages.length === 0) {
          yield { type: "thinking_delta", text: "before" };
          yield { type: "thinking_delta", text: "", signature: "sig-" };
          yield { type: "thinking_delta", text: "", signature: "one" };
          yield { type: "text_delta", text: "Looking." };
          yield { type: "thinking_delta", text: "after", signature: "sig-two" };
          yield { type: "tool_call", toolCall: { id: "a", name: "lookup", arguments: "{}" } };
        } else {
          expect(input.messages[0].content).toEqual([
            { type: "thinking", text: "before", signature: "sig-one" },
            { type: "text", text: "Looking." },
            { type: "thinking", text: "after", signature: "sig-two" },
            { type: "tool_call", toolCall: { id: "a", name: "lookup", arguments: "{}" } },
          ]);
          yield { type: "text_delta", text: "Finished." };
        }
        yield { type: "usage", usage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 } };
        yield {
          type: "usage",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          final: true,
        };
        yield { type: "done" };
      },
    },
  });
  expect(visible).toEqual(["Finished."]);
  expect(usage).toEqual([2, 2]);
});

it("replays indexed reasoning, text, and tool proposals in Anthropic block order", async () => {
  const call = { id: "indexed", name: "lookup", arguments: "{}" };
  await runChatTurn({
    model: "fixture",
    history: [],
    signal: new AbortController().signal,
    onText() {},
    tools: [{
      definition: { name: "lookup", description: "Read a label", inputSchema: z.object({}) },
      execute: async () => "value",
    }],
    provider: {
      async *chat(input) {
        if (input.messages.length === 0) {
          yield { type: "thinking_delta", text: "first", signature: "s1", blockIndex: 0 };
          yield { type: "thinking_delta", text: "", signature: "s2", blockIndex: 1 };
          yield { type: "text_delta", text: "after the proposal", blockIndex: 3 };
          yield { type: "tool_call", toolCall: call, blockIndex: 2 };
        } else {
          expect(input.messages[0].content).toEqual([
            { type: "thinking", text: "first", signature: "s1" },
            { type: "thinking", text: "", signature: "s2" },
            { type: "tool_call", toolCall: call },
            { type: "text", text: "after the proposal" },
          ]);
        }
        yield { type: "done" };
      },
    },
  });
});

it("replays Claude tool turns and carries prefix recovery into later streaming requests", async () => {
  const fetch = global.fetch;
  const encrypted = { type: "redacted_thinking", data: "opaque+fixture/==" };
  const assistant = [
    { type: "thinking", thinking: "check", signature: "signature-first" },
    encrypted,
    { type: "thinking", thinking: "", signature: "signature-empty" },
    { type: "tool_use", id: "lookup-opaque", name: "lookup", input: {} },
    { type: "text", text: "Looking." },
  ];
  const response = (blocks: Array<Record<string, unknown>>, reason: string) =>
    new Response(
      [
        { type: "message_start", message: { id: "test-message" } },
        ...blocks.flatMap((content_block, index) => [
          { type: "content_block_start", index, content_block },
          { type: "content_block_stop", index },
        ]),
        { type: "message_delta", delta: { stop_reason: reason } },
        { type: "message_stop" },
      ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    );
  const visible: string[] = [];
  let requests = 0;
  let executions = 0;
  global.fetch = async (_input, init) => {
    requests++;
    const body = JSON.parse(String(init?.body));
    if (requests === 1) {
      expect(body.system[0].text).toBe("Original workflow instructions.");
      return response(assistant, "tool_use");
    }
    expect(body.system[0].text).toBe("Updated workflow instructions.");
    const priorAssistant = body.messages[1];
    expect(priorAssistant.role).toBe("assistant");
    const replay = priorAssistant.content.map(
      ({ cache_control: _, ...block }: Record<string, unknown>) => block,
    );
    expect(replay).toEqual(assistant);
    expect(priorAssistant.content[1]).toEqual(encrypted);
    expect(body.messages[2]).toMatchObject({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "lookup-opaque", content: "value" }],
    });
    expect(new Headers(init?.headers).get("anthropic-beta"))
      .toBe("thinking-binding-controls-2026-08-01");
    if (requests === 2) {
      expect(body.thinking.block_binding).toEqual({ prefix_mismatch_behavior: "error" });
      return Response.json(
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            message:
              "messages.1.content.0: Invalid signature. The block is bound to a different conversation.",
          },
        },
        { status: 400 },
      );
    }
    expect(body.thinking.block_binding).toEqual({ prefix_mismatch_behavior: "drop_block" });
    if (requests === 3) {
      return response(
        [{ type: "tool_use", id: "lookup-again", name: "lookup", input: {} }],
        "tool_use",
      );
    }
    expect(body.messages.at(-1).content[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: "lookup-again",
      content: "value",
    });
    return response([{ type: "text", text: "Finished." }], "end_turn");
  };
  try {
    const transport = new AnthropicProvider("fixture", "https://api.anthropic.com", {
      disablePreheat: true,
      maxRetries: 0,
    });
    await runChatTurn({
      provider: {
        chat(input) {
          return transport.chat({
            ...input,
            system: input.messages.some(message => message.role === "tool")
              ? "Updated workflow instructions."
              : "Original workflow instructions.",
          });
        },
      },
      model: "claude-sonnet-5-5",
      history: [{
        id: "question",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "Look up the value." }],
      }],
      signal: new AbortController().signal,
      onText: text => visible.push(text),
      tools: [{
        definition: { name: "lookup", description: "Read a label", inputSchema: z.object({}) },
        execute: async () => {
          executions++;
          return "value";
        },
      }],
    });
    expect(requests).toBe(4);
    expect(executions).toBe(2);
    expect(visible).toEqual(["Looking.", "Finished."]);
  } finally {
    global.fetch = fetch;
  }
});

it("does not invoke any tool from a truncated or ambiguous response", async () => {
  for (const duplicate of [true, false]) {
    let executions = 0;
    await expect(runChatTurn({
      model: "fixture",
      history: [],
      signal: new AbortController().signal,
      onText() {},
      tools: [{
        definition: { name: "record", description: "Record input", inputSchema: z.object({}) },
        execute: async () => String(++executions),
      }],
      provider: {
        async *chat() {
          const toolCall = { id: "a", name: "record", arguments: "{}" };
          yield { type: "tool_call", toolCall };
          if (duplicate) {
            yield { type: "tool_call", toolCall };
            yield { type: "done" };
          }
        },
      },
    })).rejects.toThrow(duplicate ? /duplicate tool call/ : /before it completed/);
    expect(executions).toBe(0);
  }
});
