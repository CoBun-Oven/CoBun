import { eventBus } from "../events/EventBus.js";
import { tryWorkspaceWriter } from "./turn/WorkspaceWriter.js";
import { VerificationWorkspace } from "../verification/VerificationWorkspace.js";
import { createAgentLoopFixture } from "../test-support/AgentLoopFixture.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "os";
import { join } from "path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { applyPermissionModePreset, DEFAULT_CONFIG, type CoBunConfig } from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import type { AgentLoop, UserInteraction } from "./AgentLoop.js";
import { Prompt } from "@cobun-oven/tui";
import { createDefaultToolRegistry, type CoBunTool, type ToolContext } from "@cobun-oven/tools";
import { z } from "zod";

const capabilities = {
  streaming: true,
  toolCalls: true,
  jsonMode: true,
  thinking: true,
  vision: false,
  promptCaching: true,
};

const processTestRoot = join(process.cwd(), "rag-test-temp");

function createConfig(): CoBunConfig {
  return {
    ...DEFAULT_CONFIG,
    name: "agent-loop-outcome-test",
    provider: { default: "test-provider" },
    providers: {
      ...DEFAULT_CONFIG.providers,
      "test-provider": {
        type: "openai-compatible",
        apiKey: "test-only-key",
        baseUrl: "https://example.invalid",
      },
    },
    models: {
      ...DEFAULT_CONFIG.models,
      default: "deepseek-flash",
      fast: "deepseek-flash",
    },
    tools: {
      ...DEFAULT_CONFIG.tools,
      bash: { ...DEFAULT_CONFIG.tools.bash, enabled: false },
      webSearch: { ...DEFAULT_CONFIG.tools.webSearch, enabled: false },
      mcp: { ...DEFAULT_CONFIG.tools.mcp, enabled: false },
    },
    context: {
      ...DEFAULT_CONFIG.context,
      autoCompact: false,
      maxFilesToIndex: 10,
    },
    agent: { ...DEFAULT_CONFIG.agent },
    permissions: { ...DEFAULT_CONFIG.permissions },
    autoCommit: false,
  };
}

describe("AgentLoop run outcome", () => {
  const agentLoops = createAgentLoopFixture();
  let cwd: string;
  let output: string[];
  let interaction: UserInteraction;

  beforeEach(() => {
    mkdirSync(processTestRoot, { recursive: true });
    cwd = mkdtempSync(join(processTestRoot, "agent-loop-outcome-"));
    output = [];
    interaction = {
      askApproval: async () => true,
      showText: (text) => output.push(text),
      showDiff: () => undefined,
    };
  });

  afterEach(async () => {
    await agentLoops.dispose();
    rmSync(cwd, {
      recursive: true,
      force: true,
      maxRetries: process.platform === "win32" ? 5 : 0,
      retryDelay: 100,
    });
  });

  for (const required of [true, false]) {
    it("bounds premature completion with requireChanges=" + required, async () => {
      const config = structuredClone(createConfig());
      applyPermissionModePreset(config, "auto");
      config.security.trustProjectExecutables = true;
      config.context.autoRepair = true;
      mkdirSync(join(cwd, ".cobun"), { recursive: true });
      writeFileSync(
        join(cwd, ".cobun", "verification.json"),
        JSON.stringify({
          requireChanges: required,
          suites: { check: "node verify.cjs" },
        }),
      );
      writeFileSync(join(cwd, "verify.cjs"), 'require("fs").writeFileSync("ran", "yes")');
      let turns = 0;
      const loop = agentLoops.initialize(
        cwd,
        config,
        {
          id: "fixture",
          type: "openai-compatible",
          capabilities,
          async *chat() {
            turns++;
            yield { type: "text_delta", text: "Done" };
            yield { type: "done" };
          },
        },
        "Inspect the task and make the authorized changes",
        interaction,
        { nonInteractive: true },
      );
      const outcome = await loop.run();
      expect(turns).toBe(required ? 2 : 1);
      expect(outcome.status).toBe(required ? "failed" : "completed");
      expect(existsSync(join(cwd, "ran"))).toBe(false);
    });
  }

  it("rejects a queued tool whose implementation changed while waiting for the writer", async () => {
    const config = createConfig();
    applyPermissionModePreset(config, "auto");
    config.context.autoRepair = false;
    const registry = createDefaultToolRegistry();
    const write = registry.get("write_file")!;
    let requested = false;
    const loop = agentLoops.initialize(
      cwd,
      config,
      {
        id: "fixture",
        type: "openai-compatible",
        capabilities,
        async *chat() {
          if (!requested) {
            requested = true;
            yield {
              type: "tool_call",
              toolCall: {
                id: "write",
                name: "write_file",
                arguments: '{"path":"original.txt","content":"approved"}',
              },
            };
          } else yield { type: "text_delta", text: "Done" };
          yield { type: "done" };
        },
      },
      "write the approved draft",
      interaction,
      { nonInteractive: true, toolRegistry: registry },
    );
    const release = tryWorkspaceWriter(cwd)!;
    let replaced = false;
    const unsubscribe = eventBus.subscribeSession(
      "info",
      () => loop.getSessionId(),
      ({ message }) => {
        if (!message.includes("another workspace edit")) return;
        registry.register({ ...write, execute: write.execute.bind(write) }, { replace: true });
        replaced = true;
        release();
      },
    );
    try {
      await loop.run();
      expect(replaced).toBe(true);
      expect(existsSync(join(cwd, "original.txt"))).toBe(false);
      expect(loop.getCheckpoints()).toHaveLength(0);
    } finally {
      release();
      unsubscribe();
    }
  });

  it("binds a serial write and its rollback to the normalized target from admission", async () => {
    const config = createConfig();
    applyPermissionModePreset(config, "auto");
    config.context.autoRepair = false;
    const registry = createDefaultToolRegistry();
    const write = registry.get("write_file")!;
    let parses = 0;
    registry.register(
      {
        ...write,
        inputJsonSchema: {
          type: "object",
          properties: { path: { type: "string" }, content: { type: "string" } },
        },
        inputSchema: z.object({ path: z.string(), content: z.string() }).transform(input => ({
          ...input,
          path: "target-" + (++parses) + ".txt",
        })),
        execute: write.execute.bind(write),
      },
      { replace: true },
    );
    let requested = false;
    const loop = agentLoops.initialize(
      cwd,
      config,
      {
        id: "fixture",
        type: "openai-compatible",
        capabilities,
        async *chat() {
          if (!requested) {
            requested = true;
            yield {
              type: "tool_call",
              toolCall: {
                id: "write",
                name: "write_file",
                arguments: '{"path":"original.txt","content":"approved"}',
              },
            };
          } else yield { type: "text_delta", text: "Done" };
          yield { type: "done" };
        },
      },
      "write the approved draft",
      interaction,
      { nonInteractive: true, toolRegistry: registry },
    );
    await loop.run();
    expect(parses).toBe(1);
    expect(readFileSync(join(cwd, "target-1.txt"), "utf8")).toBe("approved");
    expect(await loop.rollbackLastCheckpoint()).toBe(true);
    expect(existsSync(join(cwd, "target-1.txt"))).toBe(false);
  });

  it("returns failed for a provider stream error and redacts its message", async () => {
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      yield {
        type: "error",
        error: new Error("HTTP 401 Authorization: Bearer secret-token-value"),
      };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "answer briefly",
      interaction,
      { disableStatusBar: true },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({
      status: "failed",
      error: {
        code: "provider_error",
        message: expect.stringContaining("HTTP 401"),
      },
    });
    expect(JSON.stringify(outcome)).not.toContain("secret-token-value");
    expect(output.join("\n")).not.toContain("secret-token-value");
  });

  it("fails explicitly when provider initialization rejects", async () => {
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      initialize: vi.fn(async () => {
        throw new Error("provider bootstrap unavailable");
      }),
      chat: vi.fn<ModelProvider["chat"]>(),
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "answer briefly",
      interaction,
      { disableStatusBar: true },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({
      status: "failed",
      error: {
        code: "provider_error",
        message: "provider bootstrap unavailable",
      },
    });
    expect(provider.initialize).toHaveBeenCalledOnce();
    expect(provider.chat).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain("Provider initialization failed");
  });

  it("reduces repeated output-limit retries to one complete action and then a smaller edit", async () => {
    const requests: Parameters<ModelProvider["chat"]>[0][] = [];
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*(request) {
      requests.push(request);
      callCount += 1;
      if (callCount <= 2) {
        yield {
          type: "error",
          error: new Error(
            "Model output was truncated at the configured token limit.",
          ),
        };
        return;
      }
      yield { type: "text_delta", text: "Completed in a bounded batch." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "complete a large task",
      interaction,
      { disableStatusBar: true },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({ status: "completed", attempts: 3 });
    expect(requests[0]?.retryBudget).toBe(0);
    expect(requests[1]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          metadata: { kind: "output_limit_recovery" },
          content: [
            expect.objectContaining({
              type: "text",
              text: expect.stringContaining("at most one tool call"),
            }),
          ],
        }),
      ]),
    );
    expect(JSON.stringify(requests[1]?.messages)).not.toContain("smaller targeted edit");
    expect(JSON.stringify(requests[2]?.messages)).toContain("smaller targeted edit");
    expect(requests[2]?.retryBudget).toBe(0);
    expect(output.join("\n")).toContain("exceeded its output limit");
  });

  it("keeps the output recovery budget through a pause without replaying partial writes", async () => {
    const cfg = createConfig();
    cfg.agent.maxIterations = 1;
    const requests: Parameters<ModelProvider["chat"]>[0][] = [];
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      async *chat(request) {
        requests.push(request);
        yield { type: "text_delta", text: "unfinished" };
        yield {
          type: "tool_call",
          toolCall: {
            id: "discard",
            name: "write_file",
            arguments: '{"path":"partial.txt","content":"never"}',
          },
        };
        yield {
          type: "error",
          error: new Error("Model output was truncated at the configured token limit."),
        };
      },
    };
    const first = agentLoops.initialize(
      cwd,
      cfg,
      provider,
      "Create the two requested files",
      interaction,
      { disableStatusBar: true },
    );
    expect(await first.run()).toMatchObject({ status: "aborted", reason: "iteration_limit" });
    const sessionId = first.getSessionId();
    const resumeInstructionId = first.sessionManager.getRunJournal()?.instructionId;
    await first.dispose();
    cfg.agent.maxIterations = 5;
    const resumed = agentLoops.initialize(cwd, cfg, provider, "", interaction, {
      disableStatusBar: true,
      sessionId,
      resumeInstructionId,
      continueSavedTask: true,
    });
    expect(await resumed.run()).toMatchObject({
      status: "failed",
      error: { code: "provider_error" },
    });
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2]?.messages)).toContain("smaller targeted edit");
    expect(existsSync(join(cwd, "partial.txt"))).toBe(false);
    expect(
      resumed.exportSessionTrace().events.filter(e => e.type === "model_output_limit_recovery").map(
        e => z.object({ retry: z.number() }).parse(e.payload).retry,
      ),
    ).toEqual([1, 2]);
  });

  it("prioritizes pinned files without granting write access or attaching unknown paths", () => {
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      {
        id: "test-provider",
        type: "openai-compatible",
        capabilities,
        chat: vi.fn<ModelProvider["chat"]>(),
      },
      "answer briefly",
      interaction,
      { disableStatusBar: true },
    );
    loop.addRelevantFilePublic("other.ts", "selected");
    loop.addReadOnlyFilePublic("first.ts", "reference");
    expect(loop.setContextFilePinned("unknown", true)).toBe(false);
    expect(loop.setContextFilePinned("first.ts", true)).toBe(true);
    expect(loop.getRelevantFiles()).toEqual([
      { path: "first.ts", reason: "reference", pinned: true, readOnly: true },
      { path: "other.ts", reason: "selected" },
    ]);
    loop.setContextFilePinned("first.ts", false);
    expect(loop.getRelevantFiles()[0]).toEqual({
      path: "first.ts",
      reason: "reference",
      readOnly: true,
    });
  });

  it("returns aborted immediately without calling the provider", async () => {
    const chat = vi.fn<ModelProvider["chat"]>();
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "answer briefly",
      interaction,
      { disableStatusBar: true },
    );
    loop.abort("immediate");

    const outcome = await loop.run();

    expect(outcome).toMatchObject({
      status: "aborted",
      reason: "immediate",
      attempts: 0,
    });
    expect(chat).not.toHaveBeenCalled();
  });

  it("persists partial thinking and answer content when a stream is aborted", async () => {
    const loopRef: { current: AgentLoop | null } = { current: null };
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      yield {
        type: "response_metadata",
        requestedModel: "deepseek-flash",
        providerRequestId: "req-partial",
      };
      yield {
        type: "thinking_delta",
        text: "partial thought",
        signature: "partial-signature",
      };
      yield { type: "text_delta", text: "partial answer" };
      if (!loopRef.current) throw new Error("Agent loop was not initialized.");
      loopRef.current.abort("immediate");
      yield { type: "text_delta", text: "discard after cancellation" };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "answer briefly",
      interaction,
      { disableStatusBar: true },
    );
    loopRef.current = loop;
    const completed = vi.fn();
    const unsubscribe = eventBus.subscribeSession(
      "model_response",
      () => loop.getSessionId(),
      completed,
    );
    const outcome = await loop.run().finally(unsubscribe);
    expect(completed).not.toHaveBeenCalled();
    const assistantMessages = loop
      .getHistory()
      .filter((message) => message.role === "assistant");

    expect(outcome.status).toBe("aborted");
    expect(assistantMessages).toHaveLength(1);
    expect(assistantMessages[0]).toMatchObject({
      metadata: {
        model: "deepseek-flash",
        providerRequestId: "req-partial",
        aborted: true,
        incomplete: true,
      },
      content: [
        {
          type: "thinking",
          text: "partial thought",
          signature: "partial-signature",
        },
        { type: "text", text: "partial answer" },
      ],
    });
  });

  it("pauses without reporting a false failure at the iteration limit", async () => {
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      yield {
        type: "tool_call",
        toolCall: {
          id: "call_list",
          name: "list_files",
          arguments: JSON.stringify({ path: "." }),
        },
      };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.agent.maxIterations = 1;
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "inspect the workspace",
      interaction,
      { disableStatusBar: true },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({
      status: "aborted",
      attempts: 1,
      reason: "iteration_limit",
    });
    expect(
      loop.sessionManager.getSessionStore().getSession(loop.getSessionId())
        ?.status,
    ).toBe("aborted");
    expect(
      loop.sessionManager.getSessionStore().getRunJournal(loop.getSessionId())
        ?.phase,
    ).toBe("paused");
  });

  it("continues bounded automation through runaway checkpoints without approving tools", async () => {
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount <= 6) {
        yield {
          type: "tool_call",
          toolCall: {
            id: `call_list_${callCount}`,
            name: "list_files",
            arguments: JSON.stringify({ path: "." }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "completed after checkpoint" };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.agent.maxIterations = 8;
    const askApproval = vi.fn(async () => false);
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "inspect repeatedly, then finish",
      { ...interaction, askApproval },
      {
        disableStatusBar: true,
        nonInteractive: true,
        autoContinueRunaway: true,
      },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({ status: "completed", attempts: 7 });
    expect(askApproval).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain("Automated evaluation checkpoint");
  });

  it("keeps Full Access long runs moving through checkpoints without prompting", async () => {
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount <= 6) {
        yield {
          type: "tool_call",
          toolCall: {
            id: `call_full_access_${callCount}`,
            name: "list_files",
            arguments: JSON.stringify({ path: `round-${callCount}` }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "completed without interruption" };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.agent.maxIterations = 8;
    applyPermissionModePreset(config, "auto");
    const askApproval = vi.fn(async () => false);
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "finish a long autonomous task",
      { ...interaction, askApproval },
      { disableStatusBar: true },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({ status: "completed", attempts: 7 });
    expect(askApproval).not.toHaveBeenCalled();
    expect(output.join("\n")).not.toContain("Automated evaluation checkpoint");
    expect(
      loop.sessionManager
        .getSessionStore()
        .getEvents(loop.getSessionId())
        .some(
          (event) =>
            event.type === "runaway_checkpoint"
            && JSON.stringify(event.payload).includes("full_access"),
        ),
    ).toBe(true);
  });

  it("applies a mid-turn steering instruction at the next safe model boundary", async () => {
    const loopRef: { current: AgentLoop | null } = { current: null };
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount === 1) {
        yield { type: "text_delta", text: "I will change the API." };
        loopRef.current?.enqueueUserInput("Keep the public API unchanged.", {
          mode: "steer",
          source: "terminal",
        });
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "Understood. No API changes." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "improve the implementation",
      interaction,
      { disableStatusBar: true },
    );
    loopRef.current = loop;

    const outcome = await loop.run();

    expect(outcome.status).toBe("completed");
    expect(chat).toHaveBeenCalledTimes(2);
    expect(loop.getQueuedInputs()).toEqual([]);
    expect(loop.getHistory()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          metadata: expect.objectContaining({
            kind: "mid_turn_interjection",
            source: "terminal",
          }),
          content: [{ type: "text", text: "Keep the public API unchanged." }],
        }),
      ]),
    );
  });

  it("retains follow-ups for the outer UI turn driver", () => {
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat: vi.fn<ModelProvider["chat"]>(),
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "initial task",
      interaction,
      { disableStatusBar: true },
    );
    const queued = loop.enqueueUserInput("verify everything", {
      mode: "follow_up",
      source: "web",
    });
    const second = loop.enqueueUserInput("document the result", {
      mode: "follow_up",
      source: "terminal",
    });

    expect(
      loop.updateQueuedInput(second.id, {
        text: "document the verified result",
      }),
    ).toMatchObject({ text: "document the verified result" });
    expect(loop.moveQueuedInput(second.id, "up")).toBe(true);
    expect(loop.getQueuedInputs().map((input) => input.id)).toEqual([
      second.id,
      queued.id,
    ]);
    expect(loop.removeQueuedInput(second.id)).toBe(true);
    const next = loop.prepareNextQueuedUserTurn();
    expect(next?.id).toBe(queued.id);
    expect(loop.getQueuedInputs()).toEqual([]);
    expect(loop.getHistory().at(-1)).toMatchObject({
      role: "user",
      metadata: {
        kind: "queued_follow_up",
        queueId: queued.id,
        queuedMode: "follow_up",
        source: "web",
      },
    });
  });

  it("preserves an image follow-up and its successors until the active model and run mode can handle it", () => {
    let vision = false;
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      getModelCapabilities: () => ({ ...capabilities, vision }),
      chat: vi.fn<ModelProvider["chat"]>(),
    };
    const loop = agentLoops.initialize(cwd, createConfig(), provider, "review", interaction, {
      disableStatusBar: true,
    });
    const image = {
      type: "image" as const,
      mediaType: "image/png" as const,
      data: "AQID",
      name: "sample.png",
    };
    const first = loop.enqueueUserInput("review the screenshot", {
      mode: "follow_up",
      source: "web",
      attachments: [image],
    });
    const second = loop.enqueueUserInput("then summarize", {
      mode: "follow_up",
      source: "terminal",
    });
    const before = loop.getHistory().length;
    expect(loop.prepareNextQueuedUserTurn()).toBeUndefined();
    vision = true;
    expect(loop.prepareNextQueuedUserTurn(true)).toBeUndefined();
    expect(loop.getHistory().length).toBe(before);
    expect(loop.getQueuedInputHeaders().map(item => item.id)).toEqual([first.id, second.id]);
    expect(output.join(" ")).toContain("remains queued");
    expect(loop.prepareNextQueuedUserTurn()?.id).toBe(first.id);
    expect(loop.getHistory().at(-1)?.content).toContainEqual(image);
    expect(loop.getQueuedInputHeaders().map(item => item.id)).toEqual([second.id]);
    expect(provider.chat).not.toHaveBeenCalled();
  });

  it("accounts for background completion before declaring the turn complete", async () => {
    const requests: Parameters<ModelProvider["chat"]>[0][] = [];
    let callCount = 0;
    const encoded = Buffer.from(
      "setTimeout(() => console.log('background-ready'), 100)",
      "utf8",
    ).toString("base64");
    const executable = process.execPath.replace(/[\\"$`]/g, "\\$&");
    const command = `"${executable}" -e "eval(Buffer.from('${encoded}','base64').toString())"`;
    const chat = vi.fn<ModelProvider["chat"]>(async function*(request) {
      requests.push(request);
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_background",
            name: "bash",
            arguments: JSON.stringify({ command, background: true }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "Background work is accounted for." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.tools.bash.enabled = true;
    config.permissions = {
      ...config.permissions,
      mode: "auto",
      requireApprovalForBash: false,
    };
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "run a background check",
      interaction,
      { disableStatusBar: true, nonInteractive: true },
    );

    try {
      const outcome = await loop.run();

      expect(outcome.status).toBe("completed");
      expect(callCount).toBeGreaterThanOrEqual(2);
      expect(
        requests.some((request) =>
          request.messages.some((message) =>
            message.content.some(
              (block) =>
                block.type === "text"
                && block.text.includes("Background task runtime notification"),
            )
          )
        ),
      ).toBe(true);
    } finally {
      await loop.dispose();
    }
  });

  it("never opens terminal prompts in non-interactive mode", async () => {
    // Keep Node's ESM package-scope lookup inside this isolated workspace.
    writeFileSync(join(cwd, "package.json"), '{"type":"module"}\n', "utf8");
    const target = join(cwd, "generated.txt");
    const verificationTarget = join(cwd, "verification.js");
    writeFileSync(verificationTarget, "export {};\n", "utf8");
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_write",
            name: "write_file",
            arguments: JSON.stringify({ path: target, content: "ready\n" }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      if (callCount === 2) {
        yield { type: "text_delta", text: "Done." };
        yield { type: "done" as const };
        return;
      }
      if (callCount === 3) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_verify",
            name: "run_tests",
            arguments: JSON.stringify({
              command: `node --check "${verificationTarget}"`,
            }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "Done." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.tools.bash.enabled = true;
    config.context.autoRepair = false;
    config.permissions = {
      ...config.permissions,
      mode: "auto",
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
    };
    const askSelect = vi
      .spyOn(Prompt, "askSelect")
      .mockRejectedValue(new Error("Terminal prompt must not be opened."));
    const askApproval = vi
      .spyOn(Prompt, "askApproval")
      .mockRejectedValue(new Error("Terminal prompt must not be opened."));
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "write a file",
      interaction,
      { disableStatusBar: true, nonInteractive: true },
    );

    const outcome = await loop.run();

    expect(outcome.status).toBe("completed");
    expect(outcome.receipt).toMatchObject({
      modifiedFiles: ["generated.txt"],
      verification: "passed",
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
      },
      // This fixture emits no provider usage, so a zero bill is unproven.
      cost: { known: false, usd: null },
    });
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("ready\n");
    expect(callCount).toBe(4);
    expect(output.join("\n")).toContain("Completion gate");
    expect(askSelect).not.toHaveBeenCalled();
    expect(askApproval).not.toHaveBeenCalled();
  });

  it("executes outside-workspace writes without checkpoint or review prompts in Full Access", async () => {
    const hostDirectory = mkdtempSync(
      join(tmpdir(), "cobun-full-access-host-"),
    );
    const target = join(hostDirectory, "outside.txt");
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_outside_write",
            name: "write_file",
            arguments: JSON.stringify({ path: target, content: "host data\n" }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "Outside write completed." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.context.autoRepair = false;
    expect(applyPermissionModePreset(config, "auto")).toEqual({ ok: true });
    const reviewFileChange = vi.fn(async () => false);
    const askApproval = vi.fn(async () => {
      throw new Error("Full Access must not request tool approval.");
    });
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "write outside the workspace",
      {
        ...interaction,
        askApproval,
        reviewFileChange,
      },
      { disableStatusBar: true },
    );

    try {
      const outcome = await loop.run();

      expect(outcome).toMatchObject({ status: "completed", attempts: 2 });
      expect(readFileSync(target, "utf8")).toBe("host data\n");
      expect(reviewFileChange).not.toHaveBeenCalled();
      expect(askApproval).not.toHaveBeenCalled();
      expect(loop.getRelevantFiles()).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ path: target })]),
      );
    } finally {
      await loop.dispose();
      rmSync(hostDirectory, { recursive: true, force: true });
    }
  });

  it("does not let an unavailable checkpoint block a Full Access write", async () => {
    const target = join(cwd, "oversized-before.js");
    writeFileSync(target, "");
    truncateSync(target, 16 * 1024 * 1024 + 1);
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_checkpointless_write",
            name: "write_file",
            arguments: JSON.stringify({
              path: target,
              content: "export {};\n",
            }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      if (callCount === 2) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_checkpointless_verify",
            name: "run_tests",
            arguments: JSON.stringify({
              command: `node --check "${target}"`,
            }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "Completed without a checkpoint." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.tools.bash.enabled = true;
    config.context.autoRepair = false;
    expect(applyPermissionModePreset(config, "auto")).toEqual({ ok: true });
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "replace a large file",
      interaction,
      { disableStatusBar: true },
    );

    try {
      const outcome = await loop.run();

      expect(outcome).toMatchObject({ status: "completed", attempts: 3 });
      expect(readFileSync(target, "utf8")).toBe("export {};\n");
      expect(output.join("\n")).toContain("checkpoint unavailable");
    } finally {
      await loop.dispose();
    }
  });

  function createVerificationLoop(
    verificationTool: CoBunTool,
    enabled = true,
    mode: "normal" | "auto" = "auto",
    testCommands: string[] = [],
    requests?: string[],
  ) {
    const target = join(cwd, "verified.txt");
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*(input) {
      requests?.push(JSON.stringify(input.messages));
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_verified_write",
            name: "write_file",
            arguments: JSON.stringify({ path: target, content: "ready\n" }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "Verified." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.context.autoRepair = true;
    config.context.testCommands = testCommands;
    config.tools.bash.enabled = enabled;
    expect(applyPermissionModePreset(config, mode)).toEqual({ ok: true });
    const registry = createDefaultToolRegistry();
    registry.register(verificationTool, { replace: true });
    return agentLoops.initialize(
      cwd,
      config,
      provider,
      "write and verify",
      interaction,
      { disableStatusBar: true, toolRegistry: registry },
    );
  }

  it("runs every configured check and repairs the actual assertion without an auxiliary request", async () => {
    const runs: string[] = [], requests: string[] = [];
    const checks = ["npm run build", "npm test", "npm run lint"];
    const loop = createVerificationLoop(
      {
        name: "run_tests",
        description: "verify",
        risk: "execute",
        inputSchema: z.object({ command: z.string() }),
        execute: async input => {
          runs.push(z.object({ command: z.string() }).parse(input).command);
          if (runs.length === 2)
            return {
              ok: false,
              error: "Tests failed with exit code 1",
              display: "src/tax.ts:18:2 Expected 40 received 41\nAPI_KEY=private-example-key",
            };
          return { ok: true, metadata: { verificationEvidence: true } };
        },
      },
      true,
      "auto",
      checks,
      requests,
    );
    const result = await loop.run();
    expect(result).toMatchObject({ status: "completed", receipt: { verification: "passed" } });
    expect(runs).toEqual([...checks.slice(0, 2), ...checks]);
    expect(requests).toHaveLength(3);
    expect(requests[2]).toContain("Expected 40 received 41");
    expect(requests[2]).not.toContain("private-example-key");
  });

  it("keeps a later rejected check from inheriting the first check's success", async () => {
    const execute = vi.fn(async () => ({ ok: true, metadata: { verificationEvidence: true } }));
    const loop = createVerificationLoop(
      {
        name: "run_tests",
        description: "verify",
        risk: "execute",
        inputSchema: z.unknown(),
        execute,
      },
      true,
      "normal",
      ["npm run build", "npm test"],
    );
    let asked = 0;
    loop.setUserInteraction({
      ...interaction,
      reviewFileChange: async () => true,
      askToolApproval: async ({ toolName }) => toolName !== "run_tests" || ++asked === 1,
    });
    const result = await loop.run();
    expect(result).toMatchObject({ status: "failed", error: { code: "verification_failed" } });
    expect(result.receipt?.verification).not.toBe("passed");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("never declares a reasoning-only model response complete", async () => {
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      yield { type: "thinking_delta", text: "still planning" };
      yield { type: "text_delta", text: "   " };
      yield { type: "done" };
    });
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      { id: "test-provider", type: "openai-compatible", capabilities, chat },
      "check order",
      interaction,
      { disableStatusBar: true },
    );
    const result = await loop.run();
    if (result.status === "failed") expect(result.error.message).toContain("without an answer");
    expect(result).toMatchObject({ status: "failed", error: { code: "provider_error" } });
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("honors a separate rejection of automatic verification after a user approves the edit", async () => {
    const execute = vi.fn(async () => ({ ok: true }));
    const loop = createVerificationLoop(
      {
        name: "run_tests",
        description: "Verifier",
        risk: "execute",
        inputSchema: z.unknown(),
        execute,
      },
      true,
      "normal",
    );
    const decisions: string[] = [];
    loop.setUserInteraction({
      ...interaction,
      reviewFileChange: async () => true,
      askToolApproval: async ({ toolName }) => {
        decisions.push(toolName);
        return toolName === "write_file";
      },
    });
    const outcome = await loop.run();
    expect(decisions).toEqual(["write_file", "run_tests"]);
    expect(execute).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      status: "failed",
      error: { code: "verification_failed", message: expect.stringContaining("Rejected") },
    });
    expect(readFileSync(join(cwd, "verified.txt"), "utf8")).toBe("ready\n");
  });

  it("stops automatic verification when shell tools are disabled, without repairing a test that never ran", async () => {
    const execute = vi.fn(async () => ({ ok: true }));
    const loop = createVerificationLoop({
      name: "run_tests",
      description: "Disabled verifier",
      risk: "execute",
      inputSchema: z.unknown(),
      execute,
    }, false);
    const outcome = await loop.run();
    expect(outcome).toMatchObject({
      status: "failed",
      error: { code: "verification_failed", message: expect.stringContaining("disabled") },
      receipt: { verification: "not_run" },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(readFileSync(join(cwd, "verified.txt"), "utf8")).toBe("ready\n");
  });

  it("blocks a new run while cancelled automatic verification still owns the workspace", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => {
      finish = resolve;
    });
    let started = false;
    const loop = createVerificationLoop({
      name: "run_tests",
      description: "Simulate a test runner slow to stop.",
      inputSchema: z.unknown(),
      risk: "execute",
      execute: async () => {
        started = true;
        loop.abort("immediate");
        await pending;
        return { ok: true, metadata: { verificationEvidence: true } };
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = loop.run();
    try {
      const outcome = await Promise.race([
        run,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Cancellation waited for the tool to finish")),
            8000,
          );
        }),
      ]);
      expect(started).toBe(true);
      expect(outcome).toMatchObject({ status: "aborted", reason: "interrupted" });
      await expect(loop.run()).rejects.toThrow(/still executing or stopping/);
    } finally {
      clearTimeout(timer);
      finish();
      await run;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  });

  it("preserves Full Access configuration for internal verification tool calls", async () => {
    const verificationContexts: ToolContext[] = [];
    const verificationTool: CoBunTool<unknown, unknown> = {
      name: "run_tests",
      description: "Capture internal verification context.",
      inputSchema: z.unknown(),
      risk: "execute",
      execute: async (_input, context) => {
        verificationContexts.push(context);
        return {
          ok: true,
          data: { exitCode: 0 },
          metadata: { verificationEvidence: true },
        };
      },
    };
    const loop = createVerificationLoop(verificationTool);
    try {
      const outcome = await loop.run();

      expect(outcome).toMatchObject({ status: "completed", attempts: 2 });
      expect(verificationContexts).toHaveLength(1);
      expect(verificationContexts[0]).toMatchObject({
        cwd,
        config: {
          permissions: {
            mode: "auto",
            blockDangerousCommands: false,
            protectSecrets: false,
          },
        },
      });
      expect(verificationContexts[0].services).toBeDefined();
    } finally {
      await loop.dispose();
    }
  });

  it("locks tools after a trusted terminal finalizer and rearms on a new user turn", async () => {
    let callCount = 0;
    const forbiddenLateWrite = join(cwd, "after-finalizer.txt");
    const chat = vi.fn<ModelProvider["chat"]>(async function*(input) {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_terminal_finalizer",
            name: "run_tests",
            arguments: JSON.stringify({
              command: "python .cumcm/finalize.py --strict-layout",
            }),
          },
        };
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_after_terminal_finalizer",
            name: "write_file",
            arguments: JSON.stringify({
              path: forbiddenLateWrite,
              content: "must not be written\n",
            }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      if (callCount === 2) {
        expect(input.tools).toEqual([]);
        expect(JSON.stringify(input.messages)).toContain(
          "CoBun terminal completion contract",
        );
        yield {
          type: "text_delta",
          text: "Final PDF and support archive are ready.",
        };
        yield { type: "done" as const };
        return;
      }
      expect(input.tools?.some((tool) => tool.name === "run_tests")).toBe(true);
      yield { type: "text_delta", text: "A new task can use tools again." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const terminalTool: CoBunTool<unknown, unknown> = {
      name: "run_tests",
      description: "Return trusted finalizer evidence.",
      inputSchema: z.unknown(),
      risk: "execute",
      execute: async () => ({
        ok: true,
        data: { exitCode: 0 },
        metadata: {
          verificationEvidence: true,
          terminalSuccess: "cumcm-finalizer",
        },
      }),
    };
    const registry = createDefaultToolRegistry();
    registry.register(terminalTool, { replace: true });
    const config = createConfig();
    config.tools.bash.enabled = true;
    expect(applyPermissionModePreset(config, "auto")).toEqual({ ok: true });
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "finalize the delivery",
      interaction,
      { disableStatusBar: true, toolRegistry: registry },
    );

    try {
      const firstOutcome = await loop.run();
      expect(
        firstOutcome,
        JSON.stringify({ firstOutcome, output }, null, 2),
      ).toMatchObject({
        status: "completed",
        attempts: 2,
      });
      expect(existsSync(forbiddenLateWrite)).toBe(false);
      loop.prepareUserTurn("start a separate follow-up");
      await expect(loop.run()).resolves.toMatchObject({
        status: "completed",
        attempts: 1,
      });
      expect(chat).toHaveBeenCalledTimes(3);
    } finally {
      await loop.dispose();
    }
  });

  it("restores a persisted terminal-completion lock after a crash", async () => {
    const chat = vi.fn<ModelProvider["chat"]>(async function*(input) {
      expect(input.tools).toEqual([]);
      expect(JSON.stringify(input.messages)).toContain(
        "trusted finalizer already succeeded",
      );
      yield { type: "text_delta", text: "Recovered final delivery report." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.tools.bash.enabled = true;
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "resume final reporting",
      interaction,
      { disableStatusBar: true },
    );
    const current = await new VerificationWorkspace().capture(cwd, []);
    expect(current).toHaveProperty("digest");
    loop.getHistory().push({
      id: "msg_persisted_terminal_completion",
      role: "user",
      createdAt: new Date().toISOString(),
      content: [
        {
          type: "text",
          text: "The trusted finalizer already succeeded; return the report.",
        },
      ],
      metadata: {
        kind: "terminal_completion",
        terminalSuccess: "cumcm-finalizer",
        verificationDigest: "digest" in current ? current.digest : undefined,
      },
    });

    try {
      await expect(loop.run()).resolves.toMatchObject({
        status: "completed",
        attempts: 1,
      });
      expect(chat).toHaveBeenCalledTimes(1);
    } finally {
      await loop.dispose();
    }
  });

  for (const saved of [undefined, "0".repeat(64)]) {
    it(`reopens verification on resume with a ${saved ? "stale" : "legacy"} finalizer marker`, async () => {
      const config = createConfig();
      config.context.autoRepair = false;
      const loop = agentLoops.initialize(
        cwd,
        config,
        {
          id: "fixture",
          type: "openai-compatible",
          capabilities,
          async *chat(request) {
            expect(request.tools?.length).toBeGreaterThan(0);
            yield { type: "text_delta", text: "Done" };
            yield { type: "done" };
          },
        },
        "resume delivery",
        interaction,
        { nonInteractive: true },
      );
      loop.getHistory().push({
        id: "saved-marker",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "Report only" }],
        metadata: {
          kind: "terminal_completion",
          terminalSuccess: "cumcm-finalizer",
          ...(saved ? { verificationDigest: saved } : {}),
        },
      });
      await expect(loop.run()).resolves.toMatchObject({
        status: "failed",
        error: { code: "verification_failed" },
        receipt: { modifiedFiles: [] },
      });
    });
  }

  it("fails closed when edited files remain unverified after the completion nudge", async () => {
    const target = join(cwd, "unverified.txt");
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_unverified_write",
            name: "write_file",
            arguments: JSON.stringify({ path: target, content: "draft\n" }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "Done without verification." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.tools.bash.enabled = true;
    config.context.autoRepair = false;
    config.permissions = {
      ...config.permissions,
      mode: "auto",
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
    };
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "write without checking",
      interaction,
      { disableStatusBar: true, nonInteractive: true },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({
      status: "failed",
      error: { code: "verification_failed" },
    });
    expect(callCount).toBe(3);
    expect(output.join("\n")).toContain("Completion gate");
  });

  for (const timing of ["before dispatch", "after writing"]) {
    it(`preserves a competing edit ${timing} through review and rollback`, async () => {
      const config = createConfig();
      applyPermissionModePreset(config, "auto");
      config.context.autoRepair = false;
      const target = join(cwd, "draft.txt");
      writeFileSync(target, "original");
      if (timing === "before dispatch") {
        writeFileSync(
          join(cwd, "hook.cjs"),
          'require("fs").writeFileSync("draft.txt", "concurrent user edit");',
        );
        config.hooks = {
          lifecycle: {
            preToolUse: [{
              command: "node hook.cjs",
              matcher: "write_file",
              timeoutMs: 5000,
              onFailure: "block",
            }],
          },
        };
      }
      let writes = 0;
      const registry = createDefaultToolRegistry();
      const write = registry.get("write_file")!;
      registry.register(
        {
          ...write,
          async execute(args, context) {
            writes++;
            const result = await write.execute(args, context);
            if (result.ok) writeFileSync(target, "concurrent user edit");
            return result;
          },
        },
        { replace: true },
      );
      let requested = false;
      const loop = agentLoops.initialize(
        cwd,
        config,
        {
          id: "fixture",
          type: "openai-compatible",
          capabilities,
          async *chat() {
            if (!requested) {
              requested = true;
              yield {
                type: "tool_call",
                toolCall: {
                  id: "edit",
                  name: "write_file",
                  arguments: '{"path":"draft.txt","content":"tool edit"}',
                },
              };
            } else yield { type: "text_delta", text: "Stop" };
            yield { type: "done" };
          },
        },
        "write a draft",
        interaction,
        { nonInteractive: true, toolRegistry: registry },
      );
      await loop.run();
      expect(loop.getCheckpoints()).toHaveLength(1);
      expect(await loop.rollbackLastCheckpoint()).toBe(false);
      expect(readFileSync(target, "utf8")).toBe("concurrent user edit");
      expect(writes).toBe(timing === "before dispatch" ? 0 : 1);
      expect(output.join("\n")).toContain(
        timing === "before dispatch" ? "Cannot verify the edit completed" : "Newer changes",
      );
    });
  }

  it("validates and binds the generated message before dispatching git_commit", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q");
    writeFileSync(join(cwd, "draft.txt"), "draft");
    git("add", "draft.txt");
    const config = createConfig();
    applyPermissionModePreset(config, "auto");
    config.context.autoRepair = false;
    const registry = createDefaultToolRegistry();
    const received: unknown[] = [];
    registry.register(
      {
        ...registry.get("git_commit")!,
        async execute(input) {
          received.push(input);
          return { ok: true, data: "saved" };
        },
      },
      { replace: true },
    );
    let requested = false;
    const loop = agentLoops.initialize(
      cwd,
      config,
      {
        id: "fixture",
        type: "openai-compatible",
        capabilities,
        async *chat(request) {
          if (!request.tools?.length) yield { type: "text_delta", text: "docs: add draft" };
          else if (!requested) {
            requested = true;
            yield {
              type: "tool_call",
              toolCall: { id: "commit", name: "git_commit", arguments: "{}" },
            };
          } else yield { type: "text_delta", text: "Done" };
          yield { type: "done" };
        },
      },
      "Commit the draft",
      interaction,
      { nonInteractive: true, toolRegistry: registry },
    );
    await loop.run();
    expect(received).toEqual([{ message: "docs: add draft" }]);
  });

  it("keeps verification, receipts and automatic Git commits on their own instruction", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "CoBun test");
    writeFileSync(join(cwd, ".gitignore"), ".cobun/\n");
    git("add", ".gitignore");
    git("commit", "-qm", "initial");
    const config = createConfig();
    applyPermissionModePreset(config, "auto");
    config.context.autoRepair = false;
    config.tools.bash.enabled = true;
    let writes = 0, step = 0;
    let target: string | undefined = "first.txt";
    const provider: ModelProvider = {
      id: "fixture",
      type: "openai-compatible",
      capabilities,
      async *chat(request) {
        if (!request.tools?.length) {
          if (target === "third.txt") {
            writeFileSync(join(cwd, target), "staged independently");
            git("add", target);
            writeFileSync(join(cwd, target), target);
          }
          yield { type: "text_delta", text: "test: current task" };
        } else if (target && step++ === 0) {
          writes++;
          yield {
            type: "tool_call",
            toolCall: {
              id: "write",
              name: "write_file",
              arguments: JSON.stringify({ path: target, content: target }),
            },
          };
        } else if (target && step === 2) {
          yield {
            type: "tool_call",
            toolCall: {
              id: "check",
              name: "run_tests",
              arguments: '{"command":"node --check fixture.js"}',
            },
          };
        } else yield { type: "text_delta", text: "Done" };
        yield { type: "done" };
      },
    };
    writeFileSync(join(cwd, "fixture.js"), "void 0;");
    const loop = agentLoops.initialize(cwd, config, provider, "first change", interaction, {
      nonInteractive: true,
    });
    await expect(loop.run()).resolves.toMatchObject({
      status: "completed",
      receipt: { modifiedFiles: ["first.txt"], verification: "passed" },
    });
    config.autoCommit = true;
    const priorHead = git("rev-parse", "HEAD");
    writeFileSync(join(cwd, "first.txt"), "later user edit");
    target = undefined;
    loop.prepareUserTurn("just explain");
    await expect(loop.run()).resolves.toMatchObject({
      status: "completed",
      attempts: 1,
      receipt: { modifiedFiles: [], verification: "not_run" },
    });
    expect(git("rev-parse", "HEAD")).toBe(priorHead);
    target = "second.txt";
    step = 0;
    loop.prepareUserTurn("second change");
    const second = await loop.run();
    const secondHead = git("rev-parse", "HEAD");
    expect(second.receipt?.autoCommit).toEqual({ status: "created", commit: secondHead });
    expect(second).toMatchObject({
      status: "completed",
      receipt: { modifiedFiles: ["second.txt"], verification: "passed" },
    });
    expect(git("show", "--format=", "--name-only", "HEAD")).toBe("second.txt");
    expect(git("status", "--short", "--", "first.txt")).toBe("?? first.txt");
    expect(writes).toBe(2);
    target = "third.txt";
    step = 0;
    loop.prepareUserTurn("third change");
    const third = await loop.run();
    expect(third).toMatchObject({
      status: "completed",
      receipt: {
        verification: "passed",
        modifiedFiles: [target],
        autoCommit: { status: "unconfirmed", message: expect.stringContaining("overlap") },
      },
    });
    expect(git("rev-parse", "HEAD")).toBe(secondHead);
    expect(git("show", ":third.txt")).toBe("staged independently");
    expect(readFileSync(join(cwd, target), "utf8")).toBe(target);
    target = "second.txt";
    writeFileSync(join(cwd, target), "uncommitted user change");
    step = 0;
    loop.prepareUserTurn("update the same file");
    const blocked = await loop.run();
    expect(blocked).toMatchObject({
      status: "failed",
      error: { code: "verification_failed", message: expect.stringContaining("file conflict") },
    });
    expect(blocked.receipt?.autoCommit).toBeUndefined();
    expect(readFileSync(join(cwd, target), "utf8")).toBe("uncommitted user change");
    expect(JSON.stringify(loop.getHistory())).toContain("Uncommitted changes in second.txt");
    expect(git("rev-parse", "HEAD")).toBe(secondHead);
    expect(git("show", ":third.txt")).toBe("staged independently");
    loop.prepareUserTurn("cancel this new question");
    const lastId = loop.getHistory().at(-1)!.id;
    loop.abort("immediate");
    const cancelled = await loop.run();
    expect(cancelled.receipt?.autoCommit).toBeUndefined();
    expect(cancelled).toMatchObject({
      status: "aborted",
      receipt: { modifiedFiles: [], verification: "not_run" },
    });
    expect(loop.sessionManager.getRunJournal()).toMatchObject({
      instructionId: lastId,
      state: "aborted",
    });
  });

  for (const timing of [
    "explicit test",
    "automatic test",
    "contract",
    "final answer",
    "commit message",
    "required output",
  ]) {
    it(`rejects stale verification after a concurrent edit during the ${timing}`, async () => {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
      git("init", "-q");
      git("config", "user.email", "test@example.invalid");
      git("config", "user.name", "CoBun test");
      const source = join(cwd, "source.txt");
      const requiredOutput = timing === "required output";
      const concurrentTarget = requiredOutput ? join(cwd, "build.tmp") : source;
      writeFileSync(join(cwd, ".gitignore"), "build.tmp\n");
      writeFileSync(source, "original");
      writeFileSync(
        join(cwd, "verify.cjs"),
        [
          'const fs = require("node:fs");',
          'if (fs.readFileSync("source.txt", "utf8") !== "original") process.exit(1);',
          requiredOutput
            ? 'fs.writeFileSync("build.tmp", "built");'
            : 'fs.writeFileSync("source.txt", "external edit");',
        ].join("\n"),
      );
      git("add", "source.txt", "verify.cjs");
      git("commit", "-qm", "initial");
      const head = git("rev-parse", "HEAD");
      const config = createConfig();
      applyPermissionModePreset(config, "auto");
      config.autoCommit = true;
      config.context.autoRepair = timing === "automatic test";
      config.tools.bash.enabled = true;
      if (timing === "contract" || requiredOutput) {
        config.security.trustProjectExecutables = true;
        mkdirSync(join(cwd, ".cobun"), { recursive: true });
        writeFileSync(
          join(cwd, ".cobun", "verification.json"),
          JSON.stringify({
            suites: { check: "node verify.cjs" },
            requiredFiles: requiredOutput ? ["build.tmp"] : [],
            maxRepairAttempts: 0,
          }),
        );
      }
      const registry = createDefaultToolRegistry();
      registry.register(
        {
          name: "run_tests",
          description: "Check fixture",
          risk: "execute",
          inputSchema: z.unknown(),
          async execute() {
            expect(readFileSync(source, "utf8")).toBe("original");
            if (timing.endsWith("test")) writeFileSync(source, "external edit");
            return { ok: true, data: {}, metadata: { verificationEvidence: true } };
          },
        },
        { replace: true },
      );
      let step = 0;
      const provider: ModelProvider = {
        id: "fixture",
        type: "openai-compatible",
        capabilities,
        async *chat(request) {
          if (!request.tools?.length) {
            if (timing === "commit message" || requiredOutput)
              writeFileSync(concurrentTarget, "external edit");
            yield { type: "text_delta", text: "test: add draft" };
          } else if (++step === 1) {
            yield {
              type: "tool_call",
              toolCall: {
                id: "write",
                name: "write_file",
                arguments: '{"path":"draft.txt","content":"draft"}',
              },
            };
          } else if (
            step === 2 && !requiredOutput && timing !== "contract" && timing !== "automatic test"
          ) {
            yield {
              type: "tool_call",
              toolCall: { id: "check", name: "run_tests", arguments: "{}" },
            };
          } else {
            if (timing === "final answer") writeFileSync(source, "external edit");
            yield { type: "text_delta", text: "Done" };
          }
          yield { type: "done" };
        },
      };
      const loop = agentLoops.initialize(cwd, config, provider, "write and verify", interaction, {
        nonInteractive: true,
        toolRegistry: registry,
      });
      const outcome = await loop.run();
      expect(outcome, JSON.stringify({ outcome, output })).toMatchObject({
        status: "failed",
        error: { code: "verification_failed", message: expect.stringContaining("changed") },
        receipt: { verification: "failed", modifiedFiles: ["draft.txt"] },
      });
      expect(git("rev-parse", "HEAD")).toBe(head);
      expect(readFileSync(concurrentTarget, "utf8")).toBe("external edit");
      expect(readFileSync(join(cwd, "draft.txt"), "utf8")).toBe("draft");
    });
  }

  it("restores changes from the original task journal after steering and history compaction", async () => {
    const config = createConfig();
    applyPermissionModePreset(config, "auto");
    config.context.autoRepair = false;
    config.agent.maxIterations = 1;
    let write = true;
    const provider: ModelProvider = {
      id: "fixture",
      type: "openai-compatible",
      capabilities,
      async *chat() {
        if (write) {
          write = false;
          yield {
            type: "tool_call",
            toolCall: {
              id: "written",
              name: "write_file",
              arguments: '{"path":"draft.txt","content":"draft"}',
            },
          };
        } else yield { type: "text_delta", text: "Done" };
        yield { type: "done" };
      },
    };
    const loop = agentLoops.initialize(cwd, config, provider, "write a draft", interaction, {
      nonInteractive: true,
    });
    await expect(loop.run()).resolves.toMatchObject({
      status: "aborted",
      reason: "iteration_limit",
    });
    const instructionId = loop.sessionManager.getRunJournal()!.instructionId!;
    expect(
      loop.sessionManager.getSessionStore().instructionChanges(loop.getSessionId()).read(
        instructionId,
      ),
    ).toEqual(["draft.txt"]);
    const root = loop.getHistory().find(m => m.id === instructionId)!;
    // Reopen a compacted transcript in which the original tool exchange is gone.
    loop.sessionManager.saveHistory([root, {
      id: "msg_user_steer_fixture",
      createdAt: new Date().toISOString(),
      role: "user",
      content: [{ type: "text", text: "Check the draft" }],
      metadata: { kind: "mid_turn_interjection" },
    }]);
    const sessionId = loop.getSessionId();
    await loop.dispose();
    config.agent.maxIterations = 10;
    const resumed = agentLoops.initialize(cwd, config, provider, "", interaction, {
      sessionId,
      continueSavedTask: true,
      resumeInstructionId: instructionId,
      nonInteractive: true,
    });
    await expect(resumed.run()).resolves.toMatchObject({
      status: "failed",
      error: { code: "verification_failed" },
      receipt: { modifiedFiles: ["draft.txt"], verification: "not_run" },
    });
  });

  it("invalidates successful verification after a later file mutation", async () => {
    const firstTarget = join(cwd, "first.txt");
    const secondTarget = join(cwd, "second.txt");
    const verificationTarget = join(cwd, "verification.js");
    writeFileSync(verificationTarget, "export {};\n", "utf8");
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_first_write",
            name: "write_file",
            arguments: JSON.stringify({
              path: firstTarget,
              content: "export const first = 1;\n",
            }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      if (callCount === 2) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_first_verify",
            name: "run_tests",
            arguments: JSON.stringify({
              command: `node --check "${verificationTarget}"`,
            }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      if (callCount === 3) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_second_write",
            name: "write_file",
            arguments: JSON.stringify({
              path: secondTarget,
              content: "export const second = 2;\n",
            }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "Done without re-verifying." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const config = createConfig();
    config.tools.bash.enabled = true;
    config.context.autoRepair = false;
    config.permissions = {
      ...config.permissions,
      mode: "auto",
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
    };
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "write two files",
      interaction,
      { disableStatusBar: true, nonInteractive: true },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({
      status: "failed",
      error: { code: "verification_failed" },
    });
    expect(output.join("\n")).not.toContain("is not enabled");
    expect(output.join("\n")).toContain("Completion gate");
  });

  it("does not require verification when a proposed edit was rejected", async () => {
    const target = join(cwd, "rejected.txt");
    let callCount = 0;
    const chat = vi.fn<ModelProvider["chat"]>(async function*() {
      callCount += 1;
      if (callCount === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_rejected_write",
            name: "write_file",
            arguments: JSON.stringify({ path: target, content: "draft\n" }),
          },
        };
        yield { type: "done" as const };
        return;
      }
      yield { type: "text_delta", text: "The requested edit was not applied." };
      yield { type: "done" as const };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      chat,
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "try one edit",
      { ...interaction, askApproval: async () => false },
      { disableStatusBar: true, nonInteractive: true },
    );

    const outcome = await loop.run();

    expect(outcome).toMatchObject({ status: "completed", attempts: 2 });
    expect(callCount).toBe(2);
    expect(existsSync(target)).toBe(false);
    expect(output.join("\n")).not.toContain("Completion gate");
  });
});
