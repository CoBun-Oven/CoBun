import {
  estimateTokenCount,
  registerSecretForRedaction,
  unregisterSecretForRedaction,
} from "@cobun-oven/shared";
import { buildSemanticCompactionSummary } from "./ContextWindowManager.js";
import { ConfigSchema } from "@cobun-oven/config";
import type { CoBunMessage, ModelProvider } from "@cobun-oven/model-providers";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import {
  enforceRequestContextBudget,
  executeHistoryCompaction,
  formatAutomaticCompactionNotice,
  type HistoryBudgetControllerContext,
} from "./HistoryBudgetController.js";

function createTestProvider(_models: string[] = ["small-model"]): ModelProvider {
  return {
    id: "test-provider",
    name: "Test Provider",
    capabilities: { toolCalls: true, vision: false, streaming: true },
    getModelCapabilities: (model: string) => ({
      toolCalls: true,
      vision: false,
      maxContextTokens: model === "small-model" ? 4096 : 128000,
      maxOutputTokens: 1024,
    }),
    async *chat() {
      yield { type: "text_delta", text: "Semantic digest" };
      yield { type: "finish", reason: "stop" };
    },
  } as unknown as ModelProvider;
}

describe("HistoryBudgetController", () => {
  it("compacts history deterministically, falls back cleanly on abort, and rejects unshrinkable oversized requests", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "test-provider" },
      providers: {
        "test-provider": {
          type: "openai-compatible",
          models: ["small-model", "summary-model"],
          modelCapabilities: {
            "small-model": { maxContextTokens: 4096, maxOutputTokens: 1024 },
          },
        },
      },
      models: { default: "small-model", fast: "small-model", summarizer: "summary-model" },
      context: { autoCompact: true, compactThreshold: 0.7 },
    });
    let saved: CoBunMessage[] | undefined;
    let history: CoBunMessage[] = Array.from({ length: 18 }, (_, index) => ({
      id: `msg-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      createdAt: "2026-12-10T00:00:00.000Z",
      content: [{ type: "text", text: `Turn ${index}: ${"x".repeat(420)}` }],
    }));

    const controller = new AbortController();
    const chatSummary = vi.fn(createTestProvider().chat);
    const context: HistoryBudgetControllerContext = {
      config,
      modelOverride: "small-model",
      provider: createTestProvider(),
      getHistory: () => history,
      setHistory: (next) => {
        history = next;
      },
      saveHistory: (next) => {
        saved = next;
      },
      runHook: async () => ({ ok: true }),
      chatSummary,
      getAbortSignal: () => controller.signal,
      throwIfAborted: () => {
        controller.signal.throwIfAborted();
      },
    };

    const compacted = await executeHistoryCompaction(context, "manual");
    expect(compacted.changed).toBe(true);
    expect(compacted.afterTokens).toBeLessThan(compacted.beforeTokens);
    expect(saved).toBe(history);
    expect(chatSummary.mock.calls[0]?.[0].model).toBe("small-model");
    expect(formatAutomaticCompactionNotice(compacted)).toContain(
      "Context compacted for small-model",
    );

    // Pre-cancelled signal aborts before saving history without charging semantic summary twice.
    controller.abort();
    history = [
      ...history,
      {
        id: "msg-overflow-1",
        role: "user",
        createdAt: "2026-12-10T00:00:00.000Z",
        content: [{ type: "text", text: "y".repeat(6000) }],
      },
    ];
    const snapshotBeforeAbort = history;
    await expect(executeHistoryCompaction(context, "automatic")).rejects.toThrow();
    expect(saved).not.toBe(snapshotBeforeAbort);

    // Clear abort and enforce oversized budget error when single huge message still exceeds input window.
    const activeController = new AbortController();
    context.getAbortSignal = () => activeController.signal;
    context.throwIfAborted = () => activeController.signal.throwIfAborted();
    history = [{
      id: "msg-too-large",
      role: "user",
      createdAt: "2026-12-10T00:00:00.000Z",
      content: [{ type: "text", text: "z".repeat(25_000) }],
    }];
    await expect(
      enforceRequestContextBudget(context, {
        model: "small-model",
        system: "system",
        messages: history,
      }),
    ).rejects.toMatchObject({ code: "execution_error" });
    history = [{
      id: "partial",
      role: "assistant",
      createdAt: "2026-12-10T00:00:00.000Z",
      content: [{ type: "thinking", text: "x".repeat(30000), signature: "unfinished" }],
      metadata: { incomplete: true },
    }];
    expect(
      await enforceRequestContextBudget(context, {
        model: "small-model",
        system: "system",
        messages: history,
      }),
    ).toBeNull();
  });
});

it.each(["deepseek-flash", "deepseek-v4-pro", "gateway/deepseek-flash"])(
  "keeps tool evidence through automatic %s compaction",
  async model => {
    const config = ConfigSchema.parse({ models: { default: model, fast: model } });
    const base = { createdAt: "2026-12-10T00:00:00.000Z" };
    let history: CoBunMessage[] = [{
      ...base,
      id: "user",
      role: "user",
      content: [{ type: "text", text: "Verify the project." }],
    }];
    for (let i = 0; i < 12; i++) {
      const id = "run-" + i;
      history.push(
        {
          ...base,
          id,
          role: "assistant",
          content: [
            { type: "thinking", text: "private reasoning" },
            { type: "tool_call", toolCall: { id, name: "shell", arguments: "{}" } },
          ],
        },
        {
          ...base,
          id: "output-" + i,
          role: "tool",
          content: [{
            type: "tool_result",
            toolResult: {
              name: "shell",
              toolCallId: id,
              content: "log ".repeat(240) + " FINAL-" + i,
            },
          }],
        },
      );
    }
    const source = history;
    let digest = "";
    const context: HistoryBudgetControllerContext = {
      config,
      provider: {
        ...createTestProvider(),
        type: model.includes("/") ? "openai-compatible" : "deepseek",
      },
      modelOverride: model,
      getHistory: () => history,
      setHistory: next => {
        history = next;
      },
      saveHistory: () => {},
      runHook: async () => ({ ok: true }),
      getAbortSignal: () => undefined,
      throwIfAborted: () => {},
      async *chatSummary(request) {
        digest = JSON.stringify(request.messages);
        yield { type: "text_delta", text: "Ran checks." };
        yield { type: "done" };
      },
    };
    const result = await executeHistoryCompaction(context, "automatic", 2800, model);
    expect(result.afterTokens).toBeLessThanOrEqual(2800);
    expect(digest).toContain("FINAL-0");
    expect(digest).not.toContain("private reasoning");
    expect(history.slice(-10)).toEqual(source.slice(-10));
    expect(result.truncatedToolResults).toBe(0);
    expect(JSON.stringify(source)).not.toContain("Observation masked");
  },
);

it("keeps independent results, redacts secrets and bounds the DeepSeek summary input", async () => {
  const secret = "compaction-test-only-value";
  const result: CoBunMessage = {
    role: "tool",
    id: "outputs",
    createdAt: "2026-12-10T00:00:00.000Z",
    content: ["START " + secret + " log ".repeat(3000) + " END", "parallel output"].map((
      content,
      i,
    ) => ({
      type: "tool_result",
      toolResult: { toolCallId: String(i), name: "shell", content, isError: i === 1 },
    })),
  };
  let prompt = "";
  registerSecretForRedaction(secret);
  try {
    await buildSemanticCompactionSummary(
      [result],
      {
        async *chat(request) {
          const block = request.messages[0].content[0];
          if (block.type === "text") prompt = block.text;
          yield { type: "done" };
        },
      },
      "deepseek-flash",
      { preserveToolEvidence: true, digestTokenBudget: 1300 },
    );
  } finally {
    unregisterSecretForRedaction(secret);
  }
  expect(prompt).toContain("START");
  expect(prompt).toContain("END]");
  expect(prompt).toContain("shell error: parallel output");
  expect(prompt).not.toContain(secret);
  expect(
    estimateTokenCount(
      prompt.split("--- HISTORY START ---")[1].split("--- HISTORY END ---")[0].trim(),
    ),
  ).toBeLessThanOrEqual(1300);
});
