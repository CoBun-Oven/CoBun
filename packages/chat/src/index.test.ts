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
});
