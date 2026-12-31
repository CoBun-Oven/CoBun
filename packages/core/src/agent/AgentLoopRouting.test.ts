import { createAgentLoopFixture } from "../test-support/AgentLoopFixture.js";
import {
  describe,
  it,
  expect,
  mockTools as vi,
  beforeEach,
  afterEach,
} from "../../../../scripts/testing/support.mjs";
import { buildCompactionSummary } from "./ContextWindowManager.js";
import { eventBus } from "../events/EventBus.js";
import { DEFAULT_CONFIG, HEARTH_BASE_URL, type CoBunConfig } from "@cobun-oven/config";
import { ModelProvider } from "@cobun-oven/model-providers";
import { createDefaultToolRegistry } from "@cobun-oven/tools";
import { Prompt } from "@cobun-oven/tui";
import { z } from "zod";
import fs from "fs";
import { tmpdir } from "node:os";
import path from "path";

describe("AgentLoop Fin Heuristic Routing", () => {
  const agentLoops = createAgentLoopFixture();
  let testDir: string;

  const dummyConfig: CoBunConfig = {
    ...DEFAULT_CONFIG,
    name: "test",
    provider: { default: "openai" },
    models: {
      default: "deepseek-v4-pro",
      fast: "deepseek-flash",
      planner: "deepseek-v4-pro",
      coder: "deepseek-v4-pro",
      reviewer: "deepseek-v4-pro",
      summarizer: "deepseek-flash",
      embedding: "text-embedding-3-small",
    },
    providers: { openai: { type: "openai", apiKey: "test" } },
    permissions: {
      ...DEFAULT_CONFIG.permissions,
      mode: "auto",
      allowRead: true,
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
      blockDangerousCommands: false,
      protectSecrets: false,
      protectedPaths: [],
    },
    context: {
      ...DEFAULT_CONFIG.context,
      maxFilesToIndex: 10,
      maxFileSizeKb: 10,
      ignore: [],
      autoCompact: false,
      compactThreshold: 0.75,
    },
    tools: {
      ...DEFAULT_CONFIG.tools,
      bash: {
        ...DEFAULT_CONFIG.tools.bash,
        enabled: false,
        timeoutMs: 1000,
      },
      webSearch: { ...DEFAULT_CONFIG.tools.webSearch, enabled: false },
      mcp: { ...DEFAULT_CONFIG.tools.mcp, enabled: false },
    },
    mcpServers: {},
    hooks: {},
    session: { store: "jsonl", path: ".cobun/test-sessions" },
  };

  const dummyInteraction = {
    askApproval: async () => true,
    showText: () => {},
    showDiff: () => {},
  };

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(tmpdir(), "cobun-routing-"));
  });

  afterEach(async () => {
    vi.useRealTimers();
    await agentLoops.dispose();
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, {
        recursive: true,
        force: true,
        maxRetries: process.platform === "win32" ? 5 : 0,
        retryDelay: 100,
      });
    }
  });

  it("uses the current gateway and supported effort on simple and complex automatic Task turns", async () => {
    const config = structuredClone(dummyConfig);
    config.provider.default = "hearth";
    config.providers.hearth = { type: "openai-compatible", models: ["studio", "lite"] };
    config.models.fast = "lite";
    config.models.default = "studio";
    const seen: string[] = [];
    const provider: ModelProvider = {
      id: "hearth",
      type: "openai-compatible",
      capabilities: {
        ...capableProviderDefaults(),
        thinking: true,
        reasoningEfforts: ["high"],
        vision: true,
      },
      getModelCapabilities(model) {
        return model === "studio"
          ? this.capabilities
          : { ...this.capabilities, vision: false, reasoningEfforts: ["low"] };
      },
      async *chat(input) {
        seen.push(input.model + "/" + input.thinking?.effort);
        yield { type: "text_delta", text: "Done" };
        yield { type: "done" };
      },
    };
    const loop = agentLoops.initialize(testDir, config, provider, "hi", dummyInteraction, {
      disableStatusBar: true,
    });
    loop.setTaskEffort("high");
    await loop.run();
    loop.prepareUserTurn("refactor the architecture");
    await loop.run();
    loop.setTaskEffort(undefined);
    loop.prepareUserTurn("hi", [{ type: "image", mediaType: "image/png", data: "AQ==" }]);
    await loop.run();
    expect(seen).toEqual(["studio/high", "studio/high", "studio/undefined"]);
  });

  it("binds generation to the routed Task override and refreshes it on the next run", async () => {
    const registry = createDefaultToolRegistry();
    const config = structuredClone(dummyConfig);
    const model = "creative-chat";
    config.providers.studio = {
      type: "openai-compatible",
      baseUrl: "https://studio.invalid/v1",
      apiKey: "fixture",
      modelCapabilities: { [model]: { kind: "chat", outputModalities: ["text", "video"] } },
    };
    const provider: ModelProvider = {
      id: "studio",
      type: "openai-compatible",
      capabilities: capableProviderDefaults(),
      async *chat() {
        yield { type: "text_delta", text: "Done" };
        yield { type: "done" };
      },
    };
    const loop = agentLoops.initialize(testDir, config, provider, "Hello", dummyInteraction, {
      disableStatusBar: true,
      toolRegistry: registry,
      modelOverride: model,
    });
    await loop.run();
    expect(registry.get("generate_video")?.description).toContain(model);
    const sessionId = loop.getSessionId();
    expect(loop.setSessionMedia(sessionId, "videoModel", { provider: "removed", model: "missing" }))
      .toBe(true);
    loop.prepareUserTurn("Check the selected service");
    await loop.run();
    expect(registry.get("generate_video")?.description ?? "").not.toContain(model);
    expect(loop.setSessionMedia(sessionId, "videoModel", undefined)).toBe(true);
    loop.prepareUserTurn("Use automatic generation again");
    await loop.run();
    expect(registry.get("generate_video")?.description).toContain(model);
    loop.setModelOverride("text-only");
    loop.prepareUserTurn("Hello again");
    await loop.run();
    expect(registry.get("generate_video")?.description ?? "").not.toContain(model);
    expect(config.models.default).toBe(dummyConfig.models.default);
  });

  it("discloses the routed Hearth chat model on a Task image request before submission", async () => {
    const config = structuredClone(dummyConfig);
    config.provider.default = "hearth";
    const model = "creative-chat";
    config.models.default = model;
    config.providers.hearth = {
      type: "openai-compatible",
      baseUrl: HEARTH_BASE_URL,
      apiKey: "fixture",
      models: [model],
      hearthMedia: { image: [model], video: [] },
      modelCapabilities: { [model]: { kind: "chat" } },
    };
    const registry = createDefaultToolRegistry();
    const provider: ModelProvider = {
      id: "hearth",
      type: "openai-compatible",
      capabilities: capableProviderDefaults(),
      async *chat() {
        yield { type: "text_delta", text: "Done" };
        yield { type: "done" };
      },
    };
    const approvals: string[] = [];
    const loop = agentLoops.initialize(
      testDir,
      config,
      provider,
      "画一张猫咪图",
      {
        ...dummyInteraction,
        async askToolApproval(request) {
          approvals.push(request.reason);
          return false;
        },
      },
      { disableStatusBar: true, toolRegistry: registry, modelOverride: model },
    );
    await loop.run();
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toContain("Hearth · " + model);
    loop.prepareUserTurn("请描述这张图", [{ type: "image", mediaType: "image/png", data: "AQ==" }]);
    await loop.run();
    expect(registry.get("generate_image")?.approvalLabel).toContain("× 1");
    loop.prepareUserTurn("Hello");
    await loop.run();
    expect(registry.get("generate_image")?.approvalLabel).toBe("Hearth · " + model);
  });

  it("routes an explicit image request to the admitted Task tool before model narration", async () => {
    const registry = createDefaultToolRegistry();
    const sequence: string[] = [];
    const text = "帮我生成一张风景图，夕阳下的帆船";
    registry.register(
      {
        name: "generate_image",
        description: "fixture",
        risk: "network",
        inputSchema: z.object({ path: z.string(), prompt: z.string() }),
        async execute(input) {
          const args = z.object({ path: z.string(), prompt: z.string() }).parse(input);
          sequence.push(args.prompt);
          return { ok: true, data: { status: "saved", path: args.path } };
        },
      },
      { replace: true },
    );
    const provider: ModelProvider = {
      id: "openai",
      type: "openai",
      capabilities: capableProviderDefaults(),
      async *chat() {
        sequence.push("model");
        yield { type: "text_delta", text: "Done" };
        yield { type: "done" };
      },
    };
    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      provider,
      text,
      {
        ...dummyInteraction,
        async askToolApproval() {
          sequence.push("approval");
          return true;
        },
      },
      { disableStatusBar: true, toolRegistry: registry },
    );
    await loop.run();
    expect(sequence).toEqual(["approval", text, "model"]);
  });

  it("checks an asynchronous Task video once with only its receipt", async () => {
    const registry = createDefaultToolRegistry();
    const calls: unknown[] = [];
    const text = "生成一段4秒视频，帆船驶过湖面";
    const job = "test." + "a".repeat(32);
    const schema = z.object({
      path: z.string(),
      prompt: z.string().optional(),
      duration: z.number().optional(),
      job: z.string().optional(),
    });
    registry.register(
      {
        name: "generate_video",
        description: "fixture",
        risk: "network",
        inputSchema: schema,
        async execute(input) {
          const args = schema.parse(input);
          calls.push(args);
          return { ok: true, data: { status: "pending", path: args.path, job } };
        },
      },
      { replace: true },
    );
    const provider: ModelProvider = {
      id: "openai",
      type: "openai",
      capabilities: capableProviderDefaults(),
      async *chat() {
        yield { type: "text_delta", text: "Pending" };
        yield { type: "done" };
      },
    };
    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      provider,
      text,
      {
        ...dummyInteraction,
        async askToolApproval() {
          return true;
        },
      },
      { disableStatusBar: true, toolRegistry: registry },
    );
    await loop.run();
    const path = schema.parse(calls[0]).path;
    expect(calls).toEqual([{ path, prompt: text, duration: 4 }, { path, job }]);
    const jobs = loop.sessionManager.getSessionStore().media.bind(loop.getSessionId());
    jobs.settle(path, jobs.reserve(path), job);
    loop.prepareUserTurn("hello");
    await loop.run();
    loop.prepareUserTurn("继续查询");
    await loop.run();
    expect(calls).toEqual([{ path, prompt: text, duration: 4 }, { path, job }, { path, job }]);
  });

  it("should route to default reasoning model and set high thinking budget on complex keywords", async () => {
    const chatMock = vi.fn().mockImplementation(async function*() {
      yield {
        type: "text_delta",
        text: "Response",
      };
      yield { type: "done" as const };
    });

    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "please debug the compilation error in parser.ts",
      dummyInteraction,
      { disableStatusBar: true },
    );

    await loop.run();

    expect(chatMock).toHaveBeenCalled();
    const callArgs = chatMock.mock.calls[0][0];
    expect(callArgs.model).toBe("deepseek-v4-pro");
    expect(callArgs.thinking).toEqual({
      enabled: true,
      budgetTokens: 4096,
      effort: "high",
    });
  });

  it("should route to fast model on simple query", async () => {
    const chatMock = vi.fn().mockImplementation(async function*() {
      yield {
        type: "text_delta",
        text: "Response",
      };
      yield { type: "done" as const };
    });

    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "what is this project?",
      dummyInteraction,
      { disableStatusBar: true },
    );

    await loop.run();

    expect(chatMock).toHaveBeenCalled();
    const callArgs = chatMock.mock.calls[0][0];
    expect(callArgs.model).toBe("deepseek-flash");
    expect(callArgs.thinking).toEqual({
      enabled: true,
      budgetTokens: 2048,
      effort: "low",
    });
    expect(callArgs.maxTokens).toBe(32000);
    expect(callArgs.userId).toMatch(/^[a-f0-9]{64}$/);
  });

  it("routes complex direct-mode work to the coder lane even when default equals fast", async () => {
    const chatMock = vi.fn().mockImplementation(async function*() {
      yield { type: "text_delta", text: "Response" };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "deepseek-openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;
    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        models: {
          ...dummyConfig.models,
          default: "deepseek-flash",
          fast: "deepseek-flash",
          coder: "deepseek-v4-pro",
        },
      },
      mockProvider,
      "refactor the architecture and debug the race condition",
      dummyInteraction,
      { disableStatusBar: true },
    );

    await loop.run();

    expect(chatMock.mock.calls[0][0].model).toBe("deepseek-v4-pro");
    expect(chatMock.mock.calls[0][0].thinking.enabled).toBe(true);
  });

  it("routes each new user turn independently instead of inheriting old complexity", async () => {
    const chatMock = vi.fn().mockImplementation(async function*() {
      yield { type: "text_delta", text: "Response" };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "deepseek-openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;
    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "debug the architecture race condition",
      dummyInteraction,
      { disableStatusBar: true },
    );

    await loop.run();
    loop.prepareUserTurn("list files");
    expect(loop.sessionManager.getHistory().at(-1)).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "list files" }],
    });
    await loop.run();

    expect(chatMock.mock.calls[0][0].model).toBe("deepseek-v4-pro");
    expect(chatMock.mock.calls[1][0].model).toBe("deepseek-flash");
    expect(chatMock.mock.calls[1][0].thinking).toMatchObject({
      enabled: true,
      effort: "low",
    });
  });

  it("keeps an explicit current Flash override and enables high thinking for complex work", async () => {
    const chatMock = vi.fn().mockImplementation(async function*() {
      yield { type: "text_delta", text: "Response" };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "deepseek-openai",
      chat: chatMock,
      getModelCapabilities: () => ({
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: true,
        vision: false,
        promptCaching: true,
      }),
    } as any;
    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "debug the architecture",
      dummyInteraction,
      { disableStatusBar: true, modelOverride: "deepseek-flash" },
    );

    await loop.run();

    expect(chatMock.mock.calls[0][0].model).toBe("deepseek-flash");
    expect(chatMock.mock.calls[0][0].thinking).toEqual({
      enabled: true,
      budgetTokens: 4096,
      effort: "high",
    });
  });

  it("should apply configured agent loop iteration limit", () => {
    const mockProvider: ModelProvider = {
      id: "openai",
      chat: vi.fn(),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        agent: { maxIterations: 12 },
      } as any,
      mockProvider,
      "search current weather",
      dummyInteraction,
      { disableStatusBar: true },
    );

    expect((loop as any).state.maxAttempts).toBe(12);
  });

  it("supports long workflows beyond the legacy two-hundred-iteration clamp", () => {
    const mockProvider: ModelProvider = {
      id: "openai",
      chat: vi.fn(),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        agent: { maxIterations: 512 },
      } as any,
      mockProvider,
      "complete a long document workflow",
      dummyInteraction,
      { disableStatusBar: true },
    );

    expect((loop as any).state.maxAttempts).toBe(512);
  });

  it("refreshes the configured iteration ceiling before each new user turn", () => {
    const config = {
      ...dummyConfig,
      agent: { maxIterations: 200 },
    } as any;
    const loop = agentLoops.initialize(
      testDir,
      config,
      { id: "openai", chat: vi.fn() } as any,
      "first task",
      dummyInteraction,
      { disableStatusBar: true },
    );

    config.agent.maxIterations = 500;
    loop.prepareUserTurn("second task");

    expect((loop as any).state.maxAttempts).toBe(500);
  });

  it("summarizes aggressively compacted history instead of replaying old turns", () => {
    const summary = buildCompactionSummary([
      {
        id: "old-user",
        role: "user",
        createdAt: "2026-07-01T00:00:00.000Z",
        content: [{ type: "text", text: "请全面优化 TUI 删除体验" }],
      },
      {
        id: "old-assistant",
        role: "assistant",
        createdAt: "2026-07-01T00:00:01.000Z",
        content: [
          {
            type: "tool_call",
            toolCall: {
              id: "edit-1",
              name: "edit_file",
              arguments: "{}",
            },
          },
        ],
      },
      {
        id: "old-tool",
        role: "tool",
        createdAt: "2026-07-01T00:00:02.000Z",
        content: [
          {
            type: "tool_result",
            toolResult: {
              toolCallId: "edit-1",
              name: "edit_file",
              content: "ok",
              isError: false,
            },
          },
        ],
      },
    ]);

    expect(summary).toContain("[Conversation Summary]");
    expect(summary).toContain("tool_call:edit_file");
    expect(summary).toContain("tool_result:edit_file:ok");
    expect(summary.length).toBeLessThan(700);
  });

  it("should ask only once for repeated web search approval in one run", async () => {
    const isolatedTools = createDefaultToolRegistry();
    const executeWebSearch = vi.fn(async (input: any) => ({
      ok: true,
      data: `result for ${input.query}`,
      display: `mock search for ${input.query}`,
    }));
    isolatedTools.register(
      {
        name: "web_search",
        description: "mock web search",
        inputSchema: z.object({ query: z.string() }),
        risk: "network",
        execute: executeWebSearch,
      },
      { replace: true },
    );
    const askApproval = vi.fn(async () => true);
    const askSelect = vi.spyOn(Prompt, "askSelect");

    let callCount = 0;
    const chatMock = vi.fn().mockImplementation(async function*() {
      callCount++;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "search-1",
            name: "web_search",
            arguments: JSON.stringify({ query: "杭州 2026-06-29 天气" }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      if (callCount === 2) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "search-2",
            name: "web_search",
            arguments: JSON.stringify({ query: "杭州 2026-06-29 气温" }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "done" };
      yield { type: "done" as const };
    });

    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
      getModelCapabilities: () => ({
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: false,
        vision: false,
        promptCaching: true,
      }),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        permissions: { ...dummyConfig.permissions, mode: "normal" },
        tools: {
          ...dummyConfig.tools,
          webSearch: { enabled: true },
        },
        agent: { maxIterations: 8 },
      } as any,
      mockProvider,
      "查杭州 2026-06-29 天气",
      { ...dummyInteraction, askApproval },
      { disableStatusBar: true, toolRegistry: isolatedTools },
    );

    await loop.run();

    expect(executeWebSearch).toHaveBeenCalledTimes(2);
    expect(askApproval).toHaveBeenCalledTimes(1);
    expect(askSelect).not.toHaveBeenCalledWith(
      expect.stringContaining('Confirm execution of tool "web_search"'),
      expect.anything(),
    );
    askSelect.mockRestore();
  });

  it("runs an explicitly safe read-only tool batch concurrently and preserves result order", async () => {
    const isolatedTools = createDefaultToolRegistry();
    let activeExecutions = 0;
    let maximumConcurrency = 0;
    const makeParallelRead = (name: string) => ({
      name,
      description: `parallel fixture ${name}`,
      inputSchema: z.object({ value: z.string() }),
      risk: "read" as const,
      execution: {
        version: 2 as const,
        readOnly: true,
        idempotent: true,
        concurrency: "parallel" as const,
        cancellation: "cooperative" as const,
        outputSchema: z.string(),
      },
      execute: vi.fn(async (input: { value: string }) => {
        activeExecutions += 1;
        maximumConcurrency = Math.max(maximumConcurrency, activeExecutions);
        await new Promise((resolve) => setTimeout(resolve, 25));
        activeExecutions -= 1;
        return {
          ok: true,
          data: input.value,
          display: input.value,
          metadata: {
            visualAttachments: [{
              type: "image",
              mediaType: "image/png",
              data: "aW1hZ2U=",
              name: input.value,
            }],
          },
        };
      }),
    });
    const parallelTools = Array.from(
      { length: 6 },
      (_, index) => makeParallelRead(`parallel_read_${index + 1}`),
    );
    parallelTools.forEach((tool) => isolatedTools.register(tool));

    let request = 0;
    let replayedToolResults: any[] = [];
    const chatMock = vi.fn().mockImplementation(async function*(input: any) {
      request += 1;
      if (request === 1) {
        for (let index = 0; index < parallelTools.length; index += 1) {
          yield {
            type: "tool_call",
            toolCall: {
              id: `parallel-${index + 1}`,
              name: parallelTools[index].name,
              arguments: JSON.stringify({ value: `result-${index + 1}` }),
            },
          };
        }
        yield { type: "done" as const };
        return;
      }
      replayedToolResults = input.messages.find(
        (message: any) => message.role === "tool",
      )?.content;
      yield { type: "text_delta", text: "done" };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
      capabilities: { ...capableProviderDefaults(), vision: true },
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "read two independent sources",
      dummyInteraction,
      { disableStatusBar: true, toolRegistry: isolatedTools },
    );

    await loop.run();

    const observation = loop.getHistory().find(m => m.metadata?.kind === "tool_visual_observation");
    expect(observation?.content.flatMap(block => block.type === "image" ? [block.name] : []))
      .toEqual(["result-1", "result-2", "result-3", "result-4"]);
    expect(maximumConcurrency).toBe(4);
    for (const tool of parallelTools) {
      expect(tool.execute).toHaveBeenCalledTimes(1);
    }
    expect(
      replayedToolResults.map((block) => block.toolResult.toolCallId),
    ).toEqual(Array.from({ length: 6 }, (_, index) => `parallel-${index + 1}`));
  });

  it("returns malformed tool arguments to the model instead of crashing", async () => {
    let callCount = 0;
    let replayedMessages: any[] = [];
    const chatMock = vi.fn().mockImplementation(async function*(input: any) {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "malformed-call",
            name: "read_file",
            arguments: '{"path":',
          },
        };
        yield { type: "done" as const };
        return;
      }
      replayedMessages = input.messages;
      yield { type: "text_delta", text: "recovered" };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "read a file",
      dummyInteraction,
      { disableStatusBar: true, allowedTools: ["read_file"] },
    );

    await loop.run();
    const toolMessage = replayedMessages.find(
      (message) => message.role === "tool",
    );
    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(toolMessage.content[0].toolResult).toMatchObject({
      toolCallId: "malformed-call",
      isError: true,
    });
    expect(toolMessage.content[0].toolResult.content).toContain(
      "Tool input JSON parse failed",
    );
  });

  it("applies a profile-style deny-list after global tool selection", async () => {
    let requestTools: string[] = [];
    const chatMock = vi.fn().mockImplementation(async function*(input: any) {
      requestTools = (input.tools || []).map(
        (tool: { name: string }) => tool.name,
      );
      yield { type: "text_delta", text: "safe" };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        tools: {
          ...dummyConfig.tools,
          bash: { ...dummyConfig.tools.bash, enabled: true },
        },
      },
      mockProvider,
      "inspect the workspace",
      dummyInteraction,
      { disableStatusBar: true, disallowedTools: ["read_file", "bash"] },
    );

    await loop.run();
    expect(requestTools).not.toContain("read_file");
    expect(requestTools).not.toContain("bash");
    expect(requestTools).toContain("list_files");
  });

  it("lets the model persist a task plan through the update_plan tool", async () => {
    let callCount = 0;
    const chatMock = vi.fn().mockImplementation(async function*() {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "plan-call",
            name: "update_plan",
            arguments: JSON.stringify({
              explanation: "Repository inspected",
              plan: [
                { step: "Inspect repository", status: "completed" },
                { step: "Implement fix", status: "in_progress" },
              ],
            }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "working" };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "inspect and fix this project",
      dummyInteraction,
      { disableStatusBar: true, allowedTools: ["update_plan"] },
    );

    await loop.run();

    expect(loop.getTaskPlan()?.items).toMatchObject([
      { text: "Inspect repository", status: "completed" },
      { text: "Implement fix", status: "in_progress" },
    ]);
  });

  it("compacts live lookup tool results before replaying them to the model", async () => {
    const isolatedTools = createDefaultToolRegistry();
    const longSummary = "杭州天气实时资料 ".repeat(80);
    const rawResults = Array.from({ length: 15 }, (_, index) =>
      [
        `[${index + 1}] Title: Weather Result ${index + 1}`,
        `    Link: https://example.com/weather/${index + 1}`,
        `    Summary: ${longSummary}${index + 1}`,
      ].join("\n")).join("\n\n");

    isolatedTools.register(
      {
        name: "web_search",
        description: "mock web search",
        inputSchema: z.object({ query: z.string() }),
        risk: "network",
        execute: vi.fn(async () => ({
          ok: true,
          data: rawResults,
          display: "Web search returned 15 results via Mock.",
          metadata: {
            externalUsage: {
              provider: "deepseek",
              operation: "search",
              successfulRequests: 1,
              estimatedCostUsd: 0.00075,
              pricingAsOf: "2026-11-16",
            },
          },
        })),
      },
      { replace: true },
    );

    let callCount = 0;
    let replayedMessages: any[] = [];
    const chatMock = vi.fn().mockImplementation(async function*(input: any) {
      callCount++;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "search-compact",
            name: "web_search",
            arguments: JSON.stringify({ query: "杭州天气" }),
          },
        };
        yield { type: "done" as const };
        return;
      }

      replayedMessages = input.messages;
      yield { type: "text_delta", text: "done" };
      yield { type: "done" as const };
    });

    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        permissions: { ...dummyConfig.permissions, mode: "normal" },
        tools: {
          ...dummyConfig.tools,
          webSearch: { enabled: true },
        },
      } as any,
      mockProvider,
      "查杭州天气",
      dummyInteraction,
      { disableStatusBar: true, toolRegistry: isolatedTools },
    );

    await loop.run();

    expect(loop.getSessionCost()).toBeCloseTo(0.00075, 8);
    const toolMessage = replayedMessages.find((msg) => msg.role === "tool");
    const toolResult = toolMessage?.content?.[0]?.toolResult;
    expect(toolResult?.content).toContain("Results kept for reasoning: 10/15");
    expect(toolResult?.content).toContain("Weather Result 10");
    expect(toolResult?.content).not.toContain("Weather Result 15");
    expect(toolResult?.content.length).toBeLessThan(rawResults.length);
  });

  it("uses a compact native-tool prompt when function calling is available", async () => {
    const isolatedTools = createDefaultToolRegistry();
    isolatedTools.register(
      {
        name: "web_search",
        description: "mock live lookup",
        inputSchema: z.object({
          query: z.string().describe("Search query with runtime dates."),
          maxResults: z
            .number()
            .describe("Maximum number of search results.")
            .optional(),
        }),
        risk: "network",
        execute: vi.fn(),
      },
      { replace: true },
    );

    const chatMock = vi.fn().mockImplementation(async function*() {
      yield { type: "text_delta", text: "done" };
      yield { type: "done" as const };
    });

    const mockProvider: ModelProvider = {
      id: "openai",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        tools: {
          ...dummyConfig.tools,
          webSearch: { enabled: true },
        },
      } as any,
      mockProvider,
      "search current docs",
      dummyInteraction,
      {
        disableStatusBar: true,
        allowedTools: ["web_search"],
        toolRegistry: isolatedTools,
      },
    );

    await loop.run();

    const system = chatMock.mock.calls[0][0].system;
    expect(system).toContain("### Native Tool Use");
    expect(system).toContain("Available tools: web_search");
    expect(system).not.toContain('<tool_call name="tool_name">');
  });

  it("records one cache observation per settled request and excludes absent or incomplete counters", async () => {
    let response = 0;
    const mock: ModelProvider = {
      id: "fixture-cache",
      type: "openai-compatible",
      capabilities: {
        streaming: true,
        toolCalls: true,
        thinking: false,
        jsonMode: false,
        vision: false,
        promptCaching: true,
      },
      async *chat() {
        response++;
        yield { type: "text_delta", text: "Finished." };
        if (response === 1) {
          yield {
            type: "usage",
            usage: {
              inputTokens: 2000,
              outputTokens: 0,
              totalTokens: 2000,
              cacheReadTokens: 0,
            },
          };
          yield {
            type: "usage",
            usage: {
              inputTokens: 2000,
              outputTokens: 5,
              totalTokens: 2005,
              cacheReadTokens: 1800,
              cacheWriteTokens: 100,
            },
            final: true,
          };
        } else if (response === 2) {
          yield {
            type: "usage",
            usage: {
              inputTokens: 2000,
              outputTokens: 5,
              totalTokens: 2005,
            },
            final: true,
          };
        } else {
          yield {
            type: "usage",
            usage: {
              inputTokens: 2000,
              outputTokens: 0,
              totalTokens: 2000,
              cacheReadTokens: 0,
              incomplete: true,
            },
            final: true,
          };
        }
        yield { type: "done" };
      },
    };
    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mock,
      "Check the fixture.",
      dummyInteraction,
      { disableMcp: true, disableStatusBar: true },
    );
    const cacheEvents: unknown[] = [];
    const unsubscribe = eventBus.subscribeSession(
      "cache_update",
      () => loop.getSessionId(),
      payload => cacheEvents.push(payload),
    );
    try {
      expect((await loop.run()).status).toBe("completed");
      for (const turn of ["Check it again.", "Finish the fixture."]) {
        loop.prepareUserTurn(turn);
        expect((await loop.run()).status).toBe("completed");
      }
      expect(cacheEvents).toEqual([expect.objectContaining({
        inputTokens: 2000,
        hitTokens: 1800,
        writeTokens: 100,
        missTokens: 100,
        degraded: false,
      })]);
      const files = fs.readdirSync(path.join(testDir, ".cobun", "cache-slabs"));
      const observationCount =
        files.filter(file => file.endsWith(".json")).flatMap(file =>
          JSON.parse(fs.readFileSync(path.join(testDir, ".cobun", "cache-slabs", file), "utf8"))
            .telemetry
        ).length;
      expect(observationCount).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("uses natural request-boundary caching without synthetic primer calls", async () => {
    const chatMock = vi.fn().mockImplementation(async function*() {
      yield { type: "text_delta", text: "Response" };
      yield {
        type: "usage",
        usage: {
          inputTokens: 120,
          outputTokens: 5,
          totalTokens: 125,
          cacheReadTokens: 0,
          cacheMissTokens: 120,
        },
      };
      yield { type: "done" as const };
    });

    const mockProvider: ModelProvider = {
      id: "deepseek-openai",
      type: "openai-compatible",
      chat: chatMock,
      getModelCapabilities: () => ({
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: true,
        vision: false,
        promptCaching: true,
      }),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        provider: { default: "deepseek-openai" },
      },
      mockProvider,
      "what is this project?",
      dummyInteraction,
      { disableStatusBar: true },
    );

    await loop.run();

    expect(chatMock).toHaveBeenCalledTimes(1);
    const request = chatMock.mock.calls[0][0];
    expect(request.maxTokens).toBe(32000);
    expect(request.userId).toMatch(/^[a-f0-9]{64}$/);
    expect(request.system).not.toContain("<!-- VOLATILE_CONTEXT -->");
    expect(request.messages.at(-2)?.metadata).toMatchObject({
      kind: "cobun_volatile_context",
    });
    expect(request.messages.at(-1)?.content[0].text).toBe(
      "what is this project?",
    );
  });

  it("reports unknown cost instead of inventing pricing for custom models", async () => {
    const messages: string[] = [];
    const chatMock = vi.fn().mockImplementation(async function*() {
      yield { type: "text_delta", text: "Response" };
      yield {
        type: "usage",
        usage: {
          inputTokens: 120,
          outputTokens: 5,
          totalTokens: 125,
        },
      };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "custom",
      chat: chatMock,
      capabilities: capableProviderDefaults(),
    } as any;
    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "what is this project?",
      {
        ...dummyInteraction,
        showText: (message: string) => messages.push(message),
      },
      { disableStatusBar: true, modelOverride: "vendor/future-model" },
    );

    await loop.run();

    expect(loop.isSessionCostKnown()).toBe(false);
    expect(loop.getSessionCost()).toBe(0);
    expect(messages.join("\n")).toContain("Pricing is not configured");
  });

  it("keeps system bytes stable across tool sub-turns for boundary cache hits", async () => {
    const target = path.join(testDir, "cache-boundary.txt");
    fs.writeFileSync(target, "stable", "utf8");
    let requestCount = 0;
    const chatMock = vi.fn().mockImplementation(async function*() {
      requestCount++;
      if (requestCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "read-cache-boundary",
            name: "read_file",
            arguments: JSON.stringify({ path: target }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "done" };
      yield { type: "done" as const };
    });

    const mockProvider: ModelProvider = {
      id: "deepseek-openai",
      type: "openai-compatible",
      chat: chatMock,
      getModelCapabilities: () => ({
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: true,
        vision: false,
        promptCaching: true,
      }),
    } as any;

    const loop = agentLoops.initialize(
      testDir,
      {
        ...dummyConfig,
        provider: { default: "deepseek-openai" },
      },
      mockProvider,
      "show current project file",
      dummyInteraction,
      { disableStatusBar: true },
    );

    await loop.run();

    expect(chatMock).toHaveBeenCalledTimes(2);
    const first = chatMock.mock.calls[0][0];
    const second = chatMock.mock.calls[1][0];
    expect(second.system).toBe(first.system);
    expect(second.messages.length).toBeGreaterThan(first.messages.length);
    expect(second.messages.slice(0, first.messages.length)).toEqual(
      first.messages,
    );
    expect(second.userId).toBe(first.userId);
  });

  it("concatenates split thinking signatures before replaying a tool turn", async () => {
    const target = path.join(testDir, "signature-boundary.txt");
    fs.writeFileSync(target, "stable", "utf8");
    let requestCount = 0;
    const chatMock = vi.fn().mockImplementation(async function*() {
      requestCount++;
      if (requestCount === 1) {
        yield { type: "thinking_delta", text: "reason", signature: "sig-" };
        yield { type: "thinking_delta", text: "", signature: "part" };
        yield {
          type: "tool_call",
          toolCall: {
            id: "read-signature-boundary",
            name: "read_file",
            arguments: JSON.stringify({ path: target }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "done" };
      yield { type: "done" as const };
    });
    const mockProvider: ModelProvider = {
      id: "anthropic-compatible",
      type: "anthropic-compatible",
      chat: chatMock,
      getModelCapabilities: () => ({
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: true,
        vision: false,
        promptCaching: true,
      }),
    } as any;
    const loop = agentLoops.initialize(
      testDir,
      dummyConfig,
      mockProvider,
      "debug signature replay",
      dummyInteraction,
      { disableStatusBar: true },
    );

    await loop.run();

    const secondRequest = chatMock.mock.calls[1][0];
    const assistant = secondRequest.messages.find(
      (message: any) => message.role === "assistant",
    );
    expect(assistant.content).toContainEqual({
      type: "thinking",
      text: "reason",
      signature: "sig-part",
    });
  });
});

function capableProviderDefaults() {
  return {
    streaming: true,
    toolCalls: true,
    jsonMode: true,
    thinking: true,
    vision: false,
    promptCaching: true,
  };
}
