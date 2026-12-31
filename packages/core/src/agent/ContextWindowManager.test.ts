import type { TokenUsage } from "@cobun-oven/model-providers";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { countRepairAttemptsForCurrentTask } from "../verification/RepairBudget.js";
import {
  projectInterruptedReplies,
  TASK_STATE_DELTA_MESSAGE_KIND,
  VOLATILE_CONTEXT_MESSAGE_KIND,
} from "./MessageBuilder.js";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import type { ModelProvider, CoBunMessage } from "@cobun-oven/model-providers";
import {
  buildCompactionSummary,
  buildSemanticCompactionSummary,
  compactHistoryMessages,
  estimateHistoryTokens,
  resolveContextWindowStatus,
} from "./ContextWindowManager.js";

function message(
  role: CoBunMessage["role"],
  text: string,
  index: number,
): CoBunMessage {
  return {
    id: `msg_${role}_${index}`,
    role,
    createdAt: new Date(2026, 0, 1, 0, index).toISOString(),
    content: [{ type: "text", text }],
  };
}

function longHistory(): CoBunMessage[] {
  const filler = "The quick brown fox jumps over the lazy dog. ".repeat(30);
  return Array.from({ length: 12 }, (_, index) =>
    message(
      index % 2 === 0 ? "user" : "assistant",
      `Turn ${index}: ${filler}`,
      index,
    ));
}

function stubProvider(
  events: Array<{ type: string; text?: string }>,
): ModelProvider {
  return {
    chat: async function*() {
      for (const event of events) yield event;
    },
  } as unknown as ModelProvider;
}

it("respects distinct input and output caps inside a larger context window", () => {
  const status = resolveContextWindowStatus({
    model: "future",
    config: DEFAULT_CONFIG,
    provider: {
      ...stubProvider([]),
      capabilities: {
        streaming: true,
        toolCalls: false,
        jsonMode: false,
        vision: false,
        thinking: false,
        promptCaching: false,
        maxContextTokens: 100000,
        maxInputTokens: 5000,
        maxOutputTokens: 1500,
      },
    },
    history: [],
  });
  expect(status.maxContextTokens).toBe(100000);
  expect(status.compactAtTokens).toBe(5000);
  expect(status.maxInputTokens).toBe(5000);
  expect(status.reservedOutputTokens).toBe(1500);
});

describe("compactHistoryMessages", () => {
  it("exposes dropped turns and the summary message id for refinement", () => {
    const result = compactHistoryMessages(longHistory(), {
      mode: "automatic",
      compactAtTokens: 400,
    });

    expect(result.droppedMessages).toBeGreaterThan(0);
    expect(result.droppedHistory).toHaveLength(result.droppedMessages);
    expect(result.summaryMessageId).toBeTruthy();
    const summary = result.history.find(
      (candidate) => candidate.id === result.summaryMessageId,
    );
    expect(summary?.metadata?.kind).toBe("history_compaction_summary");
  });

  it("keeps a verbatim active prompt and paired tool results through a long single turn", () => {
    const prompt = message("user", "Keep Git staging, change only the requested files.", 0);
    const history = [prompt];
    for (let index = 1; index <= 8; index++) {
      const id = `call-${index}`;
      const assistant = message("assistant", "", index * 2);
      assistant.content = [{
        type: "tool_call",
        toolCall: { id, name: "read_file", arguments: "{}" },
      }];
      const result = message("tool", "", index * 2 + 1);
      result.content = [{
        type: "tool_result",
        toolResult: {
          toolCallId: id,
          name: "read_file",
          content: `File heading ${index}\n` + "contents ".repeat(250),
        },
      }];
      history.push(assistant, result);
    }

    const compacted = compactHistoryMessages(history, { mode: "automatic", compactAtTokens: 1800 });

    expect(compacted.changed).toBe(true);
    expect(compacted.afterTokens).toBeLessThan(compacted.beforeTokens);
    expect(compacted.history.find((entry) => entry.id === prompt.id)).toEqual(prompt);
    const blocks = compacted.history.flatMap((entry) => entry.content);
    const calls = blocks.flatMap((block) => block.type === "tool_call" ? [block.toolCall.id] : []);
    const results = blocks.flatMap((block) =>
      block.type === "tool_result" ? [block.toolResult.toolCallId] : []
    );
    expect(results).toEqual(calls);
    expect(results).toContain("call-8");
  });

  it("protects the latest task snapshot and excludes superseded state from summaries", async () => {
    const prompt = message("user", "Finish the real request.", 0);
    const context = {
      ...message("user", "Workspace details.", 1),
      content: [
        { type: "text" as const, text: "Workspace details." },
        { type: "text" as const, text: "stale-context-goal must not be restored" },
      ],
      metadata: { kind: VOLATILE_CONTEXT_MESSAGE_KIND, forMessageId: prompt.id, layoutVersion: 1 },
    };
    const old = {
      ...message("user", "stale-delta-goal must not be restored", 2),
      metadata: { kind: TASK_STATE_DELTA_MESSAGE_KIND, forMessageId: prompt.id },
    };
    const clear = {
      ...message("user", "No active session goal. No active task plan.", 3),
      metadata: { kind: TASK_STATE_DELTA_MESSAGE_KIND, forMessageId: prompt.id },
    };
    const history = [
      context,
      prompt,
      old,
      clear,
      ...Array.from(
        { length: 12 },
        (_, index) => message("assistant", "Long observation. ".repeat(120), index + 4),
      ),
    ];

    const compacted = compactHistoryMessages(history, { mode: "automatic", compactAtTokens: 1200 });
    expect(compacted.history.find(entry => entry.id === clear.id)).toEqual(clear);
    expect(compacted.history.some(entry => entry.id === old.id)).toBe(false);
    const dropped = [context, old, ...history.slice(4, 6)];
    const digest = buildCompactionSummary(dropped);
    expect(digest).toContain("Workspace details.");
    expect(digest).not.toContain("stale-context-goal");
    expect(digest).not.toContain("stale-delta-goal");
    let semanticInput = "";
    const semantic = await buildSemanticCompactionSummary(dropped, {
      async *chat(input) {
        const block = input.messages[0].content[0];
        if (block?.type === "text") semanticInput = block.text;
        yield { type: "text_delta", text: "An observation was made." };
        yield { type: "done" };
      },
    }, "fixture-flash");
    expect(semantic).toContain("An observation was made.");
    expect(semanticInput).toContain("Workspace details.");
    expect(semanticInput).not.toContain("stale-context-goal");
    expect(semanticInput).not.toContain("stale-delta-goal");
  });

  it("reclaims a large superseded baseline without summarizing a short task history", () => {
    const user = message("user", "Keep working.", 0);
    const originalPlan = "Historical plan item. ".repeat(1000);
    const context: CoBunMessage = {
      ...message("user", "Workspace rules.", 1),
      content: [
        { type: "text", text: "Workspace rules." },
        { type: "text", text: originalPlan },
      ],
      metadata: { kind: VOLATILE_CONTEXT_MESSAGE_KIND, forMessageId: user.id, layoutVersion: 1 },
    };
    const clear: CoBunMessage = {
      ...message("user", "No active task plan.", 3),
      metadata: { kind: TASK_STATE_DELTA_MESSAGE_KIND, forMessageId: user.id },
    };
    const history = [
      context,
      user,
      message("assistant", "Started.", 2),
      message("assistant", "Checked one file.", 3),
      message("assistant", "Checked a second file.", 4),
      clear,
    ];

    const compacted = compactHistoryMessages(history, { mode: "automatic", compactAtTokens: 1600 });
    expect(compacted.changed).toBe(true);
    expect(compacted.droppedMessages).toBe(0);
    expect(compacted.truncatedContextMessages).toBe(1);
    expect(compacted.afterTokens).toBeLessThan(1120);
    expect(compacted.history[0].content).toEqual([{ type: "text", text: "Workspace rules." }]);
    expect(compacted.history.at(-1)).toEqual(clear);
    expect(context.content[1]).toEqual({ type: "text", text: originalPlan });
  });

  it("retains all active corrections in order without pinning earlier tasks", () => {
    const root = message("user", "Prepare the draft", 1);
    const steering = {
      ...message("user", "Check the draft", 55),
      metadata: { kind: "mid_turn_interjection" },
    };
    const correction = { ...message("user", "Keep the old API", 54), metadata: steering.metadata };
    const history = [
      message("user", "Previous task", 0),
      root,
      correction,
      ...Array.from(
        { length: 24 },
        (_, i) => message("assistant", "observations ".repeat(400), i + 2),
      ),
      steering,
      message("assistant", "tail", 56),
    ];
    const compacted = compactHistoryMessages(history, {
      mode: "manual",
      compactAtTokens: 512,
      targetHistoryTokens: 512,
    });
    expect(compacted.droppedMessages).toBeGreaterThan(0);
    expect(
      compacted.history.filter(m =>
        m.role === "user" && m.metadata?.kind !== "history_compaction_summary"
      ),
    ).toEqual([
      root,
      correction,
      steering,
    ]);
  });

  it("counts each removed repair once across repeated compaction and keeps the count local", () => {
    const root = message("user", "repair draft", 1);
    let history = [root];
    for (let round = 1; round <= 2; round++) {
      history.push({
        ...message("user", "[Verification Failed] repair draft", round),
        id: `msg_validation_err_${round}`,
        metadata: { repairFailure: "hash" + round, repairWorkspace: "snapshot" },
      });
      for (let i = 0; i < 16; i++)
        history.push(message("assistant", "long reply ".repeat(500), 100 * round + i));
      const compacted = compactHistoryMessages(history, {
        mode: "manual",
        compactAtTokens: 512,
        targetHistoryTokens: 512,
      });
      history = compacted.history;
      expect(history.some(m => m.id.startsWith("msg_validation_err_"))).toBe(false);
      expect(countRepairAttemptsForCurrentTask(history)).toBe(round);
      expect(history.find(m => m.id === root.id)?.metadata?.repairFailure).toBe("hash" + round);
      expect(JSON.stringify(projectInterruptedReplies(history))).not.toContain("repairWorkspace");
      expect(
        projectInterruptedReplies(history).find(m => m.id === root.id)?.metadata
          ?.compactedRepairAttempts,
      ).toBeUndefined();
    }
  });

  it("omits dropped-history fields when nothing is dropped", () => {
    const result = compactHistoryMessages(
      [message("user", "short", 0), message("assistant", "reply", 1)],
      { mode: "automatic", compactAtTokens: 100_000 },
    );

    expect(result.droppedMessages).toBe(0);
    expect(result.droppedHistory).toBeUndefined();
    expect(result.summaryMessageId).toBeUndefined();
  });
});

describe("resolveContextWindowStatus", () => {
  it("adapts budgets independently for each discovered provider model", () => {
    const provider = {
      getModelCapabilities: (model: string) =>
        model === "tokendance/large"
          ? {
            maxContextTokens: 256_000,
            maxOutputTokens: 64_000,
            effectiveContextWindowPercent: 0.9,
          }
          : { maxContextTokens: 64_000, maxOutputTokens: 8_000 },
    } as unknown as ModelProvider;
    const config = structuredClone(DEFAULT_CONFIG);
    config.models.fast = "tokendance/small";
    config.agent.fastMaxOutputTokens = 12_000;
    config.agent.maxOutputTokens = 48_000;

    const large = resolveContextWindowStatus({
      model: "tokendance/large",
      config,
      provider,
      history: [],
    });
    const small = resolveContextWindowStatus({
      model: "tokendance/small",
      config,
      provider,
      history: [],
    });

    expect(large).toMatchObject({
      advertisedContextTokens: 256_000,
      maxContextTokens: 230_400,
      reservedOutputTokens: 48_000,
      capabilitySource: "provider",
    });
    expect(small).toMatchObject({
      advertisedContextTokens: 64_000,
      maxContextTokens: 64_000,
      reservedOutputTokens: 8_000,
      capabilitySource: "provider",
    });
  });

  it("uses a conservative budget when a future model exposes no limits", () => {
    const status = resolveContextWindowStatus({
      model: "future-provider/unknown-model",
      config: structuredClone(DEFAULT_CONFIG),
      provider: {} as ModelProvider,
      history: [],
    });

    expect(status).toMatchObject({
      advertisedContextTokens: 128_000,
      maxContextTokens: 128_000,
      capabilitySource: "safe-default",
    });
  });
});

describe("buildSemanticCompactionSummary", () => {
  const dropped = longHistory().slice(0, 8);

  it("returns a fast-model summary with the standard header and caution", async () => {
    const provider = stubProvider([
      { type: "text_delta", text: "User asked for X. " },
      { type: "text_delta", text: "Files a.ts and b.ts were modified." },
      { type: "done" },
    ]);

    const summary = await buildSemanticCompactionSummary(
      dropped,
      provider,
      "fast-model",
    );

    expect(summary).toContain("[Conversation Summary]");
    expect(summary).toContain("Files a.ts and b.ts were modified.");
    expect(summary).toContain("Rely on recent turns");
  });

  it("forwards cancellation and accounts usage from the summarizer", async () => {
    const controller = new AbortController();
    const usage = {
      inputTokens: 20,
      outputTokens: 5,
      totalTokens: 25,
    };
    let receivedSignal: AbortSignal | undefined;
    const provider: ModelProvider = {
      id: "test",
      type: "openai-compatible",
      capabilities: {
        streaming: true,
        toolCalls: false,
        jsonMode: false,
        thinking: false,
        vision: false,
        promptCaching: false,
      },
      chat: async function*(input) {
        receivedSignal = input.abortSignal;
        yield { type: "usage", usage };
        yield { type: "text_delta", text: "summary" };
        yield { type: "done" };
      },
    };
    const observed: TokenUsage[] = [];

    const summary = await buildSemanticCompactionSummary(
      dropped,
      provider,
      "fast-model",
      {
        abortSignal: controller.signal,
        onUsage: (value) => observed.push(value),
      },
    );

    expect(summary).toContain("summary");
    expect(receivedSignal).toBe(controller.signal);
    expect(observed).toEqual([usage]);
  });

  it("returns null when the stream yields an error event", async () => {
    const provider = stubProvider([
      { type: "text_delta", text: "partial" },
      { type: "error" },
    ]);

    expect(
      await buildSemanticCompactionSummary(dropped, provider, "fast-model"),
    ).toBeNull();
  });

  it("keeps the mechanical summary on a truncated or oversized stream", async () => {
    for (const events of [
      [{ type: "text_delta", text: "unfinished summary" }],
      [{ type: "text_delta", text: "x".repeat(8001) }, { type: "done" }],
    ]) {
      expect(
        await buildSemanticCompactionSummary(
          dropped,
          stubProvider(events),
          "fast-model",
        ),
      ).toBeNull();
    }
  });

  it("returns null when the model produces no text", async () => {
    const provider = stubProvider([]);

    expect(
      await buildSemanticCompactionSummary(dropped, provider, "fast-model"),
    ).toBeNull();
  });

  it("returns null when the provider throws", async () => {
    const provider = {
      chat: () => {
        throw new Error("network down");
      },
    } as unknown as ModelProvider;

    expect(
      await buildSemanticCompactionSummary(dropped, provider, "fast-model"),
    ).toBeNull();
  });

  it("skips the model call for trivially small digests", async () => {
    let called = false;
    const provider = {
      chat: async function*() {
        called = true;
        yield { type: "text_delta", text: "should not run" };
      },
    } as unknown as ModelProvider;

    const summary = await buildSemanticCompactionSummary(
      [message("user", "tiny", 0)],
      provider,
      "fast-model",
    );

    expect(summary).toBeNull();
    expect(called).toBe(false);
  });

  it("returns null without a configured fast model", async () => {
    expect(
      await buildSemanticCompactionSummary(dropped, stubProvider([]), ""),
    ).toBeNull();
  });
});

describe("image context estimates", () => {
  it("counts image occupancy independently of base64 length and preserves history", () => {
    const history = [message("user", "Describe this screenshot", 0)];
    history[0].content.push({
      type: "image",
      mediaType: "image/png",
      data: "a".repeat(100),
    });
    const short = estimateHistoryTokens(history);
    const image = history[0].content[1];
    if (image.type !== "image") throw new Error("fixture");
    image.data = "a".repeat(1_000_000);
    expect(estimateHistoryTokens(history)).toBe(short);
    expect(short).toBeGreaterThan(4096);
    const compacted = compactHistoryMessages(history, {
      mode: "automatic",
      compactAtTokens: 100_000,
    });
    expect(compacted.changed).toBe(false);
    expect(compacted.history).toEqual(history);
    expect(image.data).toHaveLength(1_000_000);
    history[0].content.push({ ...image });
    expect(estimateHistoryTokens(history)).toBeGreaterThan(short + 4096);
  });
});

describe("deep compaction optimizations", () => {
  it("strips stale thinking blocks before compactBoundary while preserving tail thinking", () => {
    const history: CoBunMessage[] = [];
    for (let index = 0; index < 14; index++) {
      history.push(message("user", `Request ${index}: inspect module ${index}`, index * 2));
      history.push({
        id: `msg_assistant_${index}`,
        role: "assistant",
        createdAt: new Date(2026, 0, 1, 0, index * 2 + 1).toISOString(),
        content: [
          { type: "thinking", text: `Long internal chain of thought ${index} `.repeat(30) },
          { type: "text", text: `Done step ${index}.` },
        ],
      });
    }

    const result = compactHistoryMessages(history, {
      mode: "automatic",
      compactAtTokens: 500_000,
    });

    expect(result.changed).toBe(true);
    expect(result.strippedThinkingBlocks).toBeGreaterThan(0);
    const earlyAssistant = result.history.find((entry) => entry.id === "msg_assistant_0");
    expect(earlyAssistant?.content.some((block) => block.type === "thinking")).toBe(false);
    expect(earlyAssistant?.content.some((block) => block.type === "text")).toBe(true);
    const tailAssistant = result.history.find((entry) => entry.id === "msg_assistant_13");
    expect(tailAssistant?.content.some((block) => block.type === "thinking")).toBe(true);
  });

  it("deduplicates superseded file reads when the same file is later edited or re-read", () => {
    const history: CoBunMessage[] = [
      message("user", "Inspect and update src/app.ts", 0),
      {
        id: "call_read_1",
        role: "assistant",
        createdAt: new Date(2026, 0, 1, 0, 1).toISOString(),
        content: [{
          type: "tool_call",
          toolCall: {
            id: "r1",
            name: "read_file",
            arguments: JSON.stringify({ path: "src/app.ts" }),
          },
        }],
      },
      {
        id: "res_read_1",
        role: "tool",
        createdAt: new Date(2026, 0, 1, 0, 2).toISOString(),
        content: [{
          type: "tool_result",
          toolResult: {
            toolCallId: "r1",
            name: "read_file",
            content: "old file content\n".repeat(40),
          },
        }],
      },
    ];
    for (let i = 0; i < 6; i++) {
      history.push(message("user", `intermediate ${i}`, 10 + i * 2));
      history.push(message("assistant", `ack ${i}`, 11 + i * 2));
    }
    history.push({
      id: "call_edit_1",
      role: "assistant",
      createdAt: new Date(2026, 0, 1, 0, 30).toISOString(),
      content: [{
        type: "tool_call",
        toolCall: {
          id: "w1",
          name: "edit_file",
          arguments: JSON.stringify({ path: "src/app.ts" }),
        },
      }],
    });
    history.push({
      id: "res_edit_1",
      role: "tool",
      createdAt: new Date(2026, 0, 1, 0, 31).toISOString(),
      content: [{
        type: "tool_result",
        toolResult: { toolCallId: "w1", name: "edit_file", content: "ok" },
      }],
    });

    const result = compactHistoryMessages(history, {
      mode: "automatic",
      compactAtTokens: 500_000,
    });

    expect(result.changed).toBe(true);
    expect(result.deduplicatedReads).toBe(1);
    const superseded = result.history.find((entry) => entry.id === "res_read_1");
    expect(
      superseded?.content[0].type === "tool_result" ? superseded.content[0].toolResult.content : "",
    )
      .toContain("[Superseded observation: read_file(src/app.ts)");
  });

  it("preserves error head and tail while masking large non-error observations", () => {
    const errorContent = `FAIL package/test.ts\n${
      "verbose setup line\n".repeat(80)
    }AssertionError: expected true to be false at src/core.ts:42`;
    const okContent = `OK ${"verbose output ".repeat(80)}END_OK`;
    const history: CoBunMessage[] = [
      message("user", "Run build and inspect logs", 0),
      {
        id: "calls",
        role: "assistant",
        createdAt: new Date(2026, 0, 1, 0, 1).toISOString(),
        content: [
          {
            type: "tool_call",
            toolCall: {
              id: "e1",
              name: "run_command",
              arguments: JSON.stringify({ command: "pnpm test" }),
            },
          },
          {
            type: "tool_call",
            toolCall: {
              id: "o1",
              name: "read_file",
              arguments: JSON.stringify({ path: "src/big.ts" }),
            },
          },
        ],
      },
      {
        id: "res_err",
        role: "tool",
        createdAt: new Date(2026, 0, 1, 0, 2).toISOString(),
        content: [{
          type: "tool_result",
          toolResult: {
            toolCallId: "e1",
            name: "run_command",
            content: errorContent,
            isError: true,
          },
        }],
      },
      {
        id: "res_ok",
        role: "tool",
        createdAt: new Date(2026, 0, 1, 0, 3).toISOString(),
        content: [{
          type: "tool_result",
          toolResult: { toolCallId: "o1", name: "read_file", content: okContent },
        }],
      },
    ];
    for (let i = 0; i < 8; i++) {
      history.push(message("user", `follow-up ${i}`, 10 + i * 2));
      history.push(message("assistant", `reply ${i}`, 11 + i * 2));
    }

    const result = compactHistoryMessages(history, {
      mode: "automatic",
      compactAtTokens: 500_000,
    });

    const errMsg = result.history.find((entry) => entry.id === "res_err")?.content[0];
    const okMsg = result.history.find((entry) => entry.id === "res_ok")?.content[0];
    if (errMsg?.type !== "tool_result" || okMsg?.type !== "tool_result") throw new Error("fixture");
    expect(errMsg.toolResult.content).toContain("FAIL package/test.ts");
    expect(errMsg.toolResult.content).toContain(
      "AssertionError: expected true to be false at src/core.ts:42",
    );
    expect(okMsg.toolResult.content).toContain("[Observation masked: read_file(src/big.ts)");
  });

  it("extracts a deterministic artifact ledger and merges prior summaries incrementally", async () => {
    const priorText = [
      "[Conversation Summary]",
      "## Session Intent & Constraints\nImplement OAuth flow without changing database schema.",
      "## Decisions & Rejected Approaches\nChose PKCE over implicit grant. ".repeat(15),
      "[Compacted Artifacts]",
      "- Modified files: src/auth/pkce.ts",
      "- Inspected files: src/auth/config.ts",
      "- Commands: pnpm test:auth (ok)",
    ].join("\n");
    const priorMsg: CoBunMessage = {
      id: "msg_prior_summary",
      role: "user",
      createdAt: new Date(2026, 0, 1, 0, 0).toISOString(),
      content: [{ type: "text", text: priorText }],
      metadata: { kind: "history_compaction_summary" },
    };
    const editCall: CoBunMessage = {
      id: "msg_edit",
      role: "assistant",
      createdAt: new Date(2026, 0, 1, 0, 1).toISOString(),
      content: [{
        type: "tool_call",
        toolCall: {
          id: "w2",
          name: "edit_file",
          arguments: JSON.stringify({ path: "src/auth/token.ts" }),
        },
      }],
    };
    const editResult: CoBunMessage = {
      id: "msg_edit_res",
      role: "tool",
      createdAt: new Date(2026, 0, 1, 0, 2).toISOString(),
      content: [{
        type: "tool_result",
        toolResult: { toolCallId: "w2", name: "edit_file", content: "ok" },
      }],
    };

    const mechanical = buildCompactionSummary([priorMsg, editCall, editResult]);
    expect(mechanical).toContain("src/auth/pkce.ts");
    expect(mechanical).toContain("src/auth/token.ts");
    expect(mechanical).toContain("[Compacted Artifacts]");

    let capturedPrompt = "";
    const provider = {
      chat: async function*(input: { messages: CoBunMessage[] }) {
        const block = input.messages[0].content[0];
        capturedPrompt = block.type === "text" ? block.text : "";
        yield { type: "text_delta" as const, text: "## Session Intent & Constraints\nMerged." };
        yield { type: "done" as const };
      },
    } as unknown as ModelProvider;

    const merged = await buildSemanticCompactionSummary(
      [priorMsg, editCall, editResult],
      provider,
      "fast-model",
    );

    expect(capturedPrompt).toContain("--- PRIOR SUMMARY ---");
    expect(capturedPrompt).toContain("Chose PKCE over implicit grant.");
    expect(capturedPrompt).not.toContain("[Compacted Artifacts]");
    expect(merged).toContain("[Conversation Summary]");
    expect(merged).toContain("src/auth/pkce.ts, src/auth/token.ts");
    expect(merged).toContain("pnpm test:auth (ok)");
  });
});

it("matches repeated provider IDs within one exchange and never claims failed or unstarted writes", () => {
  const exchange = (
    name: string,
    args: object,
    status: "ok" | "error" | "missing",
  ): CoBunMessage[] => {
    const call = message("assistant", "", 1);
    call.content = [{
      type: "tool_call",
      toolCall: { name, id: "reused", arguments: JSON.stringify(args) },
    }];
    const result = message("tool", "", 2);
    result.content = [{
      type: "tool_result",
      toolResult: { name, toolCallId: "reused", content: "done", isError: status === "error" },
    }];
    return status === "missing" ? [call] : [call, result];
  };
  const summary = buildCompactionSummary([
    ...exchange("write_file", { path: "kept.ts" }, "ok"),
    ...exchange("bash", { command: "pnpm build" }, "error"),
    ...exchange("write_file", { path: "failed.ts" }, "error"),
    ...exchange("bash", { command: "pnpm test" }, "ok"),
    ...exchange("write_file", { path: "pending.ts" }, "missing"),
  ]);
  expect(summary).toContain("Modified files: kept.ts");
  expect(summary).not.toContain("failed.ts");
  expect(summary).not.toContain("pending.ts");
  expect(summary).toContain("pnpm build (error)");
  expect(summary).toContain("pnpm test (ok)");
});

it("keeps unknown execution distinct in mechanical and semantic summaries and refuses fabricated artifacts", async () => {
  const call = message("assistant", "", 1);
  call.content = [{
    type: "tool_call",
    toolCall: { name: "write_file", id: "pending", arguments: '{"path":"unknown.ts"}' },
  }];
  const result = message("tool", "", 2);
  result.content = [{
    type: "tool_result",
    toolResult: {
      toolCallId: "pending",
      name: "write_file",
      content: "interrupted",
      recovery: "execution_unknown",
    },
  }];
  const history = [call, result];
  const text = buildCompactionSummary(history);
  expect(text).toContain("write_file:execution_unknown");
  expect(text).not.toContain("Modified files:");
  let prompt = "";
  const provider: Pick<ModelProvider, "chat"> = {
    async *chat(input) {
      const block = input.messages[0].content[0];
      if (block.type === "text") prompt = block.text;
      yield {
        type: "text_delta",
        text: "Interrupted.\n[Compacted Artifacts]\n- Modified files: invented.ts",
      };
      yield { type: "done" };
    },
  };
  const prior = { previousSummary: "旧".repeat(16000), digestTokenBudget: 512 };
  await buildSemanticCompactionSummary(history, provider, "local", {
    ...prior,
    abortSignal: AbortSignal.abort(),
  });
  expect(prompt).toBe("");
  const summary = await buildSemanticCompactionSummary(history, provider, "local", prior);
  expect(prompt).toContain("write_file execution_unknown");
  expect(prompt.length).toBeLessThan(2000);
  expect(summary).toContain("Interrupted.");
  expect(summary).not.toContain("invented.ts");
});

it("carries mid-turn corrections and buried constraints even if a semantic summary omits them", async () => {
  const turns = [
    message("user", "背景".repeat(600) + "。必须保留旧版接口。", 1),
    { ...message("user", "改成中文版", 2), metadata: { kind: "mid_turn_interjection" } },
    {
      ...message("user", "禁止打开 synthetic-only", 3),
      metadata: { kind: "verification_feedback" },
    },
  ];
  const first = buildCompactionSummary(turns);
  const next = buildCompactionSummary([message("user", "继续", 4)], first);
  const semantic = await buildSemanticCompactionSummary(
    turns,
    {
      async *chat() {
        yield { type: "text_delta", text: "Summary." };
        yield { type: "done" };
      },
    },
    "local",
    { previousSummary: next },
  );
  for (const body of [first, next, semantic]) {
    expect(body).toContain("• 必须保留旧版接口");
    expect(body).toContain("• 改成中文版");
    expect(body).not.toContain("• 禁止打开 synthetic-only");
    expect(body?.match(/Historical user constraints/g)).toHaveLength(1);
  }
});
