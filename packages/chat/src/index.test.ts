import { z } from "zod";
import type { ModelProvider } from "@cobun-oven/model-providers";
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
