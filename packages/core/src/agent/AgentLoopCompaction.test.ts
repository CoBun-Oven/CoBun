import { buildCompactionSummary } from "./compaction/Summary.js";
import { createAgentLoopFixture } from "../test-support/AgentLoopFixture.js";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { DEFAULT_CONFIG, type CoBunConfig } from "@cobun-oven/config";
import { z } from "zod";
import type {
  ModelCapabilities,
  ModelProvider,
  CoBunMessage,
  CoBunToolDefinition,
} from "@cobun-oven/model-providers";
import { isContextWindowError, isOutputTokenLimitError } from "./ContextWindowManager.js";
import { VOLATILE_CONTEXT_MESSAGE_KIND } from "./MessageBuilder.js";

describe("AgentLoop model-aware context compaction", () => {
  const agentLoops = createAgentLoopFixture();
  const workspaces: string[] = [];

  afterEach(async () => {
    await agentLoops.dispose();
    for (const workspace of workspaces.splice(0)) {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  function createLoop() {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-compaction-"));
    workspaces.push(cwd);
    const config: CoBunConfig = {
      ...DEFAULT_CONFIG,
      models: {
        ...DEFAULT_CONFIG.models,
        default: "small-model",
        fast: "fast-model",
      },
      context: {
        ...DEFAULT_CONFIG.context,
        autoCompact: true,
        compactThreshold: 0.75,
      },
      agent: {
        ...DEFAULT_CONFIG.agent,
        maxOutputTokens: 1024,
        fastMaxOutputTokens: 512,
      },
      tools: {
        ...DEFAULT_CONFIG.tools,
        bash: { ...DEFAULT_CONFIG.tools.bash, enabled: false },
        webSearch: { ...DEFAULT_CONFIG.tools.webSearch, enabled: false },
        mcp: { ...DEFAULT_CONFIG.tools.mcp, enabled: false },
      },
      mcpServers: {},
      hooks: {},
    };
    const capabilities = (model: string): ModelCapabilities => ({
      streaming: true,
      toolCalls: true,
      jsonMode: true,
      thinking: false,
      vision: false,
      promptCaching: true,
      maxContextTokens: model === "large-model" ? 32_000 : 4096,
      maxOutputTokens: model === "fast-model" ? 512 : 2048,
    });
    const provider: ModelProvider = {
      id: "test",
      type: "openai-compatible",
      capabilities: capabilities("small-model"),
      getModelCapabilities: capabilities,
      chat: vi.fn(),
    };
    const interaction = {
      askApproval: vi.fn(async () => true),
      showText: vi.fn(),
      showDiff: vi.fn(),
    };
    return {
      loop: agentLoops.initialize(cwd, config, provider, "test", interaction, {
        disableStatusBar: true,
      }),
      interaction,
      provider,
      config,
    };
  }

  function message(index: number): CoBunMessage {
    return {
      id: `message-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      createdAt: new Date(index * 1000).toISOString(),
      content: [
        {
          type: "text",
          text: `第 ${index} 轮需要保留的工程决策：${"上下文".repeat(80)}`,
        },
      ],
    };
  }

  it("allows explicit local compaction without a provider call", async () => {
    const { loop, provider } = createLoop();
    const state = (loop as unknown as { state: { history: CoBunMessage[] } }).state;
    state.history = Array.from({ length: 16 }, (_, index) => message(index));
    const revision = loop.getHistoryRevision();
    const result = await loop.compactHistoryPublic("local");
    expect(result.changed).toBe(true);
    expect(result.afterTokens).toBeLessThan(result.beforeTokens);
    expect(loop.getHistoryRevision()).not.toBe(revision);
    expect(provider.chat).not.toHaveBeenCalled();
    expect(loop.getHistory().at(-1)?.id).toBe("message-15");
    expect(loop.hasCompactionCopy()).toBe(true);
    const original = loop.getSessionId();
    expect(loop.forkSession("original", { beforeCompaction: true })?.id).not.toBe(original);
    expect(loop.getHistory()).toHaveLength(16);
    expect(loop.getHistory()[0].id).toBe("message-0");
    expect(loop.hasCompactionCopy()).toBe(false);
  });

  it("recognizes common provider context-limit errors", () => {
    expect(
      isContextWindowError(
        new Error("This model's maximum context length is 4096 tokens"),
      ),
    ).toBe(true);
    expect(isContextWindowError("input tokens exceed the token limit")).toBe(
      true,
    );
    expect(isContextWindowError("HTTP 429 overloaded")).toBe(false);
    expect(
      isContextWindowError(
        "Model output was truncated at the configured token limit.",
      ),
    ).toBe(false);
    expect(
      isOutputTokenLimitError(
        "Model output was truncated at the configured token limit.",
      ),
    ).toBe(true);
  });

  it("derives thresholds and output headroom from the active model", () => {
    const { loop } = createLoop();

    expect(loop.getContextWindowStatus()).toMatchObject({
      model: "small-model",
      maxContextTokens: 4096,
      reservedOutputTokens: 1024,
      compactAtTokens: 3072,
    });

    loop.setModelOverride("large-model");
    expect(loop.getContextWindowStatus()).toMatchObject({
      model: "large-model",
      maxContextTokens: 32_000,
      reservedOutputTokens: 1024,
      compactAtTokens: 24_000,
    });
  });

  it("reuses history token estimates across status polls and updates them for edits, model, and provider changes", () => {
    const { loop, provider, config } = createLoop();
    const estimate = vi.fn(() => 1234);
    provider.estimateImageTokens = estimate;
    loop.prepareUserTurn("image", [{ type: "image", mediaType: "image/png", data: "AA==" }]);
    const first = loop.getContextWindowStatus();
    expect(estimate).toHaveBeenCalledTimes(1);
    config.context.compactThreshold = 0.5;
    expect(loop.getContextWindowStatus().compactAtTokens).toBeLessThan(first.compactAtTokens);
    expect(estimate).toHaveBeenCalledTimes(1);
    loop.getContextWindowStatus("large-model");
    expect(estimate).toHaveBeenCalledTimes(2);
    loop.prepareUserTurn("continued");
    loop.getContextWindowStatus("large-model");
    expect(estimate).toHaveBeenCalledTimes(3);
    const alternate = vi.fn(() => 2500);
    loop.setProvider({ ...provider, estimateImageTokens: alternate });
    expect(loop.getContextWindowStatus("large-model").estimatedHistoryTokens).toBeGreaterThan(
      first.estimatedHistoryTokens,
    );
    expect(alternate).toHaveBeenCalledTimes(1);
  });

  it("preserves conversation history while switching provider and context window", () => {
    const { loop } = createLoop();
    const state = (loop as unknown as { state: { history: CoBunMessage[] } })
      .state;
    state.history = [message(1), message(2)];
    const before = structuredClone(state.history);
    const largeProvider: ModelProvider = {
      id: "secondary-gateway",
      type: "openai-compatible",
      capabilities: {
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        maxContextTokens: 1_048_576,
      },
      getModelCapabilities: () => ({
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        maxContextTokens: 1_048_576,
        maxOutputTokens: 65_536,
      }),
      chat: vi.fn(),
    };

    loop.setProvider(largeProvider);
    loop.setModelOverride("secondary-large-model");

    expect(loop.getHistory()).toEqual(before);
    expect(loop.getContextWindowStatus()).toMatchObject({
      model: "secondary-large-model",
      maxContextTokens: 1_048_576,
      compactAtTokens: 786_432,
    });
  });

  it("synchronizes resumed session metadata with the current runtime", async () => {
    const { loop } = createLoop();
    const sessionId = loop.getSessionId();
    loop.setModelOverride("large-model");
    const workspace = (loop as unknown as { cwd: string }).cwd;
    const config = loop.getConfig();
    const provider: ModelProvider = {
      id: "resumed-provider",
      type: "openai-compatible",
      capabilities: loop.getProvider().capabilities,
      getModelCapabilities: loop.getProvider().getModelCapabilities,
      chat: vi.fn(),
    };
    await loop.dispose();
    const resumed = agentLoops.initialize(
      workspace,
      config,
      provider,
      "resume",
      {
        askApproval: vi.fn(async () => true),
        showText: vi.fn(),
        showDiff: vi.fn(),
      },
      {
        disableStatusBar: true,
        sessionId,
        modelOverride: "large-model",
      },
    );

    expect(resumed.getSessionId()).toBe(sessionId);
    expect(
      resumed.getSessions().find(({ id }) => id === sessionId),
    ).toMatchObject({
      provider: "resumed-provider",
      model: "large-model",
    });
  });

  it("supports manual compaction and persists a bounded recent tail", async () => {
    const { loop } = createLoop();
    const state = (loop as unknown as { state: { history: CoBunMessage[] } })
      .state;
    state.history = Array.from({ length: 16 }, (_, index) => message(index));

    const result = await loop.compactHistoryPublic();

    expect(result.changed).toBe(true);
    expect(result.droppedMessages).toBeGreaterThan(0);
    expect(result.afterTokens).toBeLessThan(result.beforeTokens);
    expect(loop.getHistory()[0].metadata?.kind).toBe(
      "history_compaction_summary",
    );
    expect(loop.getHistory().at(-1)?.id).toBe("message-15");
  });

  it("does not replace a short history with a larger summary", async () => {
    const { loop } = createLoop();
    const state = (loop as unknown as { state: { history: CoBunMessage[] } })
      .state;
    state.history = Array.from({ length: 5 }, (_, index) => ({
      ...message(index),
      content: [{ type: "text", text: `short ${index}` }],
    }));

    const result = await loop.compactHistoryPublic();

    expect(result.changed).toBe(false);
    expect(result.afterTokens).toBe(result.beforeTokens);
    expect(loop.getHistory()).toHaveLength(5);
  });

  it("accounts for visual tokens and tool schemas at the request boundary", async () => {
    const { loop } = createLoop();
    loop.getProvider().estimateImageTokens = () => 150;
    const user = message(0);
    user.content.push({ type: "image", mediaType: "image/png", data: "a".repeat(1_000_000) });
    const guard = loop as unknown as {
      state: { history: CoBunMessage[] };
      compactOversizedRequest(
        model: string,
        system: string,
        messages: CoBunMessage[],
        tools?: CoBunToolDefinition[],
      ): Promise<unknown>;
    };
    guard.state.history = [user];

    expect(await guard.compactOversizedRequest("small-model", "system", [user])).toBeNull();
    const tools = [{
      name: "large_schema",
      description: "Interface",
      inputSchema: z.string().describe("large ".repeat(2200)),
    }];
    await expect(guard.compactOversizedRequest("small-model", "system", [user], tools))
      .rejects.toThrow("exceeds small-model's context budget");
    expect(loop.getHistory()).toEqual([user]);
  });

  it("includes system and volatile context when guarding a request", async () => {
    const { loop } = createLoop();
    const state = (loop as unknown as { state: { history: CoBunMessage[] } })
      .state;
    state.history = [
      ...Array.from({ length: 10 }, (_, index) => message(index)),
      {
        id: "volatile",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "代码摘录".repeat(1200) }],
        metadata: { kind: VOLATILE_CONTEXT_MESSAGE_KIND },
      },
      {
        id: "current-user",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "继续完成当前任务" }],
      },
    ];

    const result = await (
      loop as unknown as {
        compactOversizedRequest(
          model: string,
          system: string,
          messages: CoBunMessage[],
        ): Promise<{ changed: boolean; truncatedContextMessages: number }>;
      }
    ).compactOversizedRequest(
      "small-model",
      "system rules ".repeat(300),
      state.history,
    );

    expect(result?.changed).toBe(true);
    expect(result?.truncatedContextMessages).toBeGreaterThan(0);
    expect(JSON.stringify(loop.getHistory())).toContain(
      "volatile context compacted",
    );
    expect(loop.getHistory().at(-1)?.id).toBe("current-user");
  });

  it("incrementally merges prior compaction summaries and preserves touched file artifacts across passes", async () => {
    const prompts: string[] = [];
    const { loop } = createLoop();
    loop.getProvider().chat = vi.fn(async function*(input: { messages: CoBunMessage[] }) {
      const first = input.messages[0]?.content[0];
      if (first?.type === "text") prompts.push(first.text);
      yield { type: "text_delta", text: "## Session Intent & Constraints\nContinued work." };
      yield { type: "done" };
    }) as unknown as ModelProvider["chat"];
    const state = (loop as unknown as { state: { history: CoBunMessage[] } }).state;
    state.history = [
      {
        id: "prior-summary",
        role: "user",
        createdAt: new Date(2026, 0, 1, 0, 0).toISOString(),
        content: [{
          type: "text",
          text: [
            "[Conversation Summary]",
            "Keep API compatibility with v1.",
            "[Compacted Artifacts]",
            "- Modified files: src/legacy.ts",
          ].join("\n"),
        }],
        metadata: { kind: "history_compaction_summary" },
      },
      {
        id: "edit-call",
        role: "assistant",
        createdAt: new Date(2026, 0, 1, 0, 1).toISOString(),
        content: [{
          type: "tool_call",
          toolCall: {
            id: "edit-1",
            name: "edit_file",
            arguments: JSON.stringify({ path: "src/next.ts" }),
          },
        }],
      },
      {
        id: "edit-res",
        role: "tool",
        createdAt: new Date(2026, 0, 1, 0, 2).toISOString(),
        content: [{
          type: "tool_result",
          toolResult: { toolCallId: "edit-1", name: "edit_file", content: "updated src/next.ts" },
        }],
      },
      ...Array.from({ length: 12 }, (_, index) => message(index)),
    ];

    const result = await loop.compactHistoryPublic();

    expect(result.changed).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Keep API compatibility with v1.");
    const summaryText = loop.getHistory()[0]?.content[0];
    expect(summaryText?.type === "text" ? summaryText.text : "").toContain(
      "src/legacy.ts, src/next.ts",
    );
  });
});

it("retains early user constraints and decisions when tool chatter fills the tail", () => {
  const text = (role: "user" | "assistant", value: string): CoBunMessage => ({
    id: value,
    createdAt: new Date(0).toISOString(),
    role,
    content: [{ type: "text", text: value }],
  });
  const summary = buildCompactionSummary([
    text("user", "keep client compatibility"),
    text("assistant", "Decided to preserve the schema"),
    ...Array.from({ length: 32 }, (_, i) => text("assistant", "status " + i)),
  ]);
  expect(summary).toContain("keep client compatibility");
  expect(summary).toContain("preserve the schema");
  expect(summary).toContain("status 31");
});
