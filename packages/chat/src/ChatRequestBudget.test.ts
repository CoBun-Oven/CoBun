import { z } from "zod";
import { projectModelInputTokens, type CoBunMessage } from "@cobun-oven/model-providers";
import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { fitChatRequest } from "./ChatRequestBudget.js";
import { runChatTurn } from "./index.js";

function entry(role: CoBunMessage["role"], text: string): CoBunMessage {
  return { id: crypto.randomUUID(), createdAt: "", role, content: [{ type: "text", text }] };
}

describe("Chat request context admission", () => {
  it("keeps the longest complete recent exchanges, preserving system instructions", () => {
    const system = entry("system", "Reply concisely");
    const oversized = entry("user", "过".repeat(2000));
    const orphan = entry("assistant", "old response");
    const recent = [entry("user", "question"), entry("assistant", "answer"), entry("user", "now")];
    const input = { model: "fixture", messages: [system, oversized, orphan, ...recent] };
    const inputTokens = projectModelInputTokens({ ...input, messages: [system, ...recent] });
    const fitted = fitChatRequest(input, { inputTokens, outputTokens: 73 }, {});
    expect(fitted.messages).toEqual([system, ...recent]);
    expect(fitted.maxTokens).toBe(73);
    expect(input.messages).toHaveLength(6);
  });

  it("applies the host compaction threshold to history while allowing a larger current prompt", () => {
    const current = entry("user", "大".repeat(600));
    const previous = [entry("user", "question"), entry("assistant", "answer")];
    const input = { model: "fixture", messages: [...previous, current] };
    const hard = projectModelInputTokens(input);
    const fitted = fitChatRequest(
      input,
      { inputTokens: hard, preferredInputTokens: 350, outputTokens: 64 },
      {},
    );
    expect(fitted.messages).toEqual([current]);
  });

  it("accounts for model-specific image tokens in both current and past exchanges", () => {
    const image = entry("user", "Image");
    image.content.push({ type: "image", mediaType: "image/png", data: "x".repeat(50000) });
    const provider = { estimateImageTokens: () => 2000 };
    const request = { model: "fixture", messages: [image] };
    expect(() => fitChatRequest(request, { inputTokens: 1000, outputTokens: 200 }, provider))
      .toThrow("context window");
    expect(fitChatRequest(request, { inputTokens: 3000, outputTokens: 200 }, provider).messages)
      .toEqual([image]);
    const next = entry("user", "new question");
    const history = [image, entry("assistant", "old response"), next];
    expect(
      fitChatRequest(
        { ...request, messages: history },
        { inputTokens: 1000, outputTokens: 200 },
        provider,
      ).messages,
    ).toEqual([next]);
  });

  it("rejects an oversized current request including tool definitions before provider dispatch", async () => {
    let calls = 0;
    await expect(runChatTurn({
      provider: {
        async *chat() {
          calls++;
          yield { type: "done" };
        },
      },
      model: "fixture",
      history: [entry("user", "Short prompt")],
      system: "System instruction",
      tools: [{
        definition: { name: "lookup", description: "大".repeat(600), inputSchema: z.object({}) },
        execute: async () => "",
      }],
      budget: { inputTokens: 350, outputTokens: 50 },
      signal: new AbortController().signal,
      onText() {},
    })).rejects.toThrow("context window");
    expect(calls).toBe(0);
  });

  it("bounds follow-up requests while retaining tool identities, small results and original observations", async () => {
    let calls = 0;
    const observed: string[] = [];
    const large = "BEGIN" + '😀"\n'.repeat(6000) + "END";
    await runChatTurn({
      provider: {
        async *chat(input) {
          calls++;
          expect(projectModelInputTokens(input)).toBeLessThanOrEqual(600);
          expect(input.maxTokens).toBe(80);
          if (calls === 1) {
            for (const id of ["small", "big"]) {
              yield {
                type: "tool_call",
                toolCall: { id, name: "lookup", arguments: JSON.stringify({ id }) },
              };
            }
          } else {
            expect(input.messages.map(message => message.role)).toEqual([
              "user",
              "assistant",
              "tool",
            ]);
            const results = input.messages.at(-1)!.content.flatMap(block =>
              block.type === "tool_result" ? [block.toolResult] : []
            );
            expect(results.map(item => item.toolCallId)).toEqual(["small", "big"]);
            expect(results[0].content).toBe("complete");
            expect(results[1].content).toContain("truncated");
            expect(results[1].content.startsWith("BEGIN")).toBe(true);
            expect(results[1].content.endsWith("END")).toBe(true);
            expect(results[1].content).not.toMatch(/[\uD800-\uDFFF]/u);
          }
          yield { type: "done" };
        },
      },
      model: "fixture",
      history: [entry("user", "Look these up")],
      tools: [{
        definition: {
          name: "lookup",
          description: "Look up",
          inputSchema: z.object({ id: z.string() }),
        },
        execute: async input => (input as { id: string }).id === "small" ? "complete" : large,
      }],
      budget: { inputTokens: 600, outputTokens: 80 },
      signal: new AbortController().signal,
      onText() {},
      onToolEnd: (_call, result) => observed.push(result.content),
    });
    expect(calls).toBe(2);
    expect(observed).toEqual(["complete", large]);
  });
});
