import { createAgentLoopFixture } from "../test-support/AgentLoopFixture.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { DEFAULT_CONFIG, type CoBunConfig } from "@cobun-oven/config";
import {
  ProviderError,
  type ModelChatInput,
  type ModelProvider,
} from "@cobun-oven/model-providers";
import type { UserInteraction } from "./AgentLoop.js";

/**
 * Offline weak-model regression suite.
 *
 * Local and non-frontier models fail in characteristic ways: they emit tool
 * calls as plain text, repeat identical calls without progress, and hit
 * provider overload. These tests drive the real AgentLoop with a scripted
 * provider that reproduces each behavior and assert the harness carries the
 * task to completion anyway — no API key required.
 */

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
    name: "agent-loop-weak-model-test",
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
      default: "deepseek-v4-pro",
      coder: "deepseek-v4-pro",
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
      autoRepair: false,
      maxFilesToIndex: 10,
    },
    agent: { ...DEFAULT_CONFIG.agent },
    autoCommit: false,
  };
}

function textOf(input: ModelChatInput): string {
  return JSON.stringify(input.messages);
}

describe("AgentLoop weak-model harness regressions", () => {
  const agentLoops = createAgentLoopFixture();
  let cwd: string;
  let output: string[];
  let interaction: UserInteraction;

  beforeEach(() => {
    mkdirSync(processTestRoot, { recursive: true });
    cwd = mkdtempSync(join(processTestRoot, "weak-model-"));
    output = [];
    interaction = {
      askApproval: async () => true,
      askToolApproval: async () => true,
      reviewFileChange: async () => true,
      showText: (text) => output.push(text),
      showDiff: () => undefined,
    };
  });

  afterEach(async () => {
    await agentLoops.dispose();
    rmSync(cwd, {
      recursive: true,
      force: true,
      maxRetries: process.platform === "win32" ? 10 : 0,
      retryDelay: 100,
    });
  });

  it("recovers a Hermes-style text tool call and actually executes it", async () => {
    // Keep Node's ESM package-scope lookup inside this isolated workspace.
    writeFileSync(join(cwd, "package.json"), '{"type":"module"}\n', "utf8");
    writeFileSync(join(cwd, "verification.js"), "export {};\n", "utf8");
    const chat: ModelProvider["chat"] & {
      mock: { calls: Parameters<ModelProvider["chat"]>[] };
    } = vi.fn<ModelProvider["chat"]>(async function*(input) {
      if (chat.mock.calls.length === 1) {
        yield {
          type: "text_delta",
          text: "I will create the file now.\n<tool_call>\n"
            + '{"name": "write_file", "arguments": {"path": "notes.txt", "content": "harness works"}}\n'
            + "</tool_call>",
        };
        yield { type: "done" };
        return;
      }
      if (chat.mock.calls.length === 2) {
        // The recovered call must have really executed before this turn.
        expect(textOf(input)).toContain("notes.txt");
        yield { type: "text_delta", text: "The file was created." };
        yield { type: "done" };
        return;
      }
      if (chat.mock.calls.length === 3) {
        expect(textOf(input)).toContain("CoBun completion gate");
        const executable = process.execPath.replace(/[\\"$`]/g, "\\$&");
        yield {
          type: "tool_call",
          toolCall: {
            id: "call_verify_notes",
            name: "run_tests",
            arguments: JSON.stringify({
              command: `"${executable}" --check verification.js`,
            }),
          },
        };
        yield { type: "done" };
        return;
      }
      yield { type: "text_delta", text: "The file was created." };
      yield { type: "done" };
    });
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities: { ...capabilities, toolCalls: false },
      chat,
    };
    const config = createConfig();
    config.tools.bash.enabled = true;
    const loop = agentLoops.initialize(
      cwd,
      config,
      provider,
      "create a notes file",
      interaction,
      { disableStatusBar: true },
    );

    const outcome = await loop.run();

    expect(outcome.status).toBe("completed");
    expect(chat).toHaveBeenCalledTimes(4);
    const notesPath = join(cwd, "notes.txt");
    expect(existsSync(notesPath)).toBe(true);
    expect(readFileSync(notesPath, "utf8")).toContain("harness works");
  });

  it("pauses repeated unchanged reads, preserves full evidence and resumes on demand", async () => {
    const file = "evidence.txt";
    const text = "alpha beta gamma ".repeat(300);
    writeFileSync(join(cwd, file), text);
    let requests = 0;
    const prompts: string[] = [];
    const chat: ModelProvider["chat"] = async function*(input) {
      prompts.push(textOf(input));
      if (++requests <= 8)
        yield {
          type: "tool_call",
          toolCall: {
            id: "r" + requests,
            name: "read_file",
            arguments: JSON.stringify({ path: file }),
          },
        };
      else yield { type: "text_delta", text: "Resumed and finished." };
      yield { type: "done" };
    };
    const config = createConfig();
    config.agent.maxIterations = 30;
    const loop = agentLoops.initialize(
      cwd,
      config,
      { id: "test-provider", type: "openai-compatible", capabilities, chat },
      "inspect this file",
      interaction,
      { disableStatusBar: true },
    );
    const paused = await loop.run();
    expect(paused).toMatchObject({ status: "aborted", reason: "iteration_limit", attempts: 8 });
    expect(requests).toBe(8);
    expect(prompts[7]).toContain("Fresh read");
    expect(prompts[7]).toContain("[Loop guard]");
    expect(
      loop.getHistory().filter(message =>
        message.role === "tool" && JSON.stringify(message).includes(text)
      ),
    ).toHaveLength(8);
    expect((await loop.run()).status).toBe("completed");
    expect(requests).toBe(9);
  });

  it("injects a loop-guard nudge after repeated identical failing calls", async () => {
    let sawNudge = false;
    const chat: ModelProvider["chat"] & {
      mock: { calls: Parameters<ModelProvider["chat"]>[] };
    } = vi.fn<ModelProvider["chat"]>(async function*(input) {
      const call = chat.mock.calls.length;
      if (call <= 2) {
        yield {
          type: "tool_call",
          toolCall: {
            id: `tc_read_${call}`,
            name: "read_file",
            arguments: JSON.stringify({ path: "missing-file.txt" }),
          },
        };
        yield { type: "done" };
        return;
      }
      sawNudge = textOf(input).includes("[Loop guard]");
      yield { type: "text_delta", text: "I am blocked: the file is absent." };
      yield { type: "done" };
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
      "inspect the missing file",
      interaction,
      { disableStatusBar: true },
    );

    const outcome = await loop.run();

    expect(outcome.status).toBe("completed");
    expect(chat).toHaveBeenCalledTimes(3);
    expect(sawNudge).toBe(true);
    expect(output.join("\n")).toContain("Loop guard");
  });

  it("falls back to the fast lane on overload and recovers to the primary lane", async () => {
    writeFileSync(join(cwd, "data.txt"), "alpha", "utf8");
    writeFileSync(join(cwd, "data2.txt"), "beta", "utf8");
    const modelsSeen: string[] = [];
    const chat: ModelProvider["chat"] & {
      mock: { calls: Parameters<ModelProvider["chat"]>[] };
    } = vi.fn<ModelProvider["chat"]>(async function*(input) {
      modelsSeen.push(input.model);
      const call = chat.mock.calls.length;
      if (call === 1) {
        throw new ProviderError("OVERLOADED", "Primary lane has no capacity", { retryable: false });
      }
      if (call === 2 || call === 3) {
        yield {
          type: "tool_call",
          toolCall: {
            id: `tc_data_${call}`,
            name: "read_file",
            arguments: JSON.stringify({
              path: call === 2 ? "data.txt" : "data2.txt",
            }),
          },
        };
        yield { type: "done" };
        return;
      }
      yield { type: "text_delta", text: "Diagnosis complete." };
      yield { type: "done" };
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
      // "diagnose" routes the request onto the quality lane so the recovery
      // back from the fast lane is observable.
      "diagnose the data files",
      interaction,
      { disableStatusBar: true },
    );

    const outcome = await loop.run();

    expect(outcome.status).toBe("completed");
    expect(modelsSeen).toEqual([
      "deepseek-v4-pro",
      "deepseek-flash",
      "deepseek-flash",
      "deepseek-v4-pro",
    ]);
  });

  it("does not repeat a paid turn when an adapter only reports a timeout or an ambiguous server failure", async () => {
    for (const error of [
      new Error("request timed out"),
      new ProviderError("SERVER", "upstream failure", { retryable: true }),
    ]) {
      const models: string[] = [];
      const provider: ModelProvider = {
        id: "gateway",
        type: "openai-compatible",
        capabilities,
        async *chat(input) {
          models.push(input.model);
          yield { type: "error", error };
        },
      };
      const loop = agentLoops.initialize(
        cwd,
        createConfig(),
        provider,
        "diagnose the data",
        interaction,
        { disableStatusBar: true },
      );
      expect((await loop.run()).status).toBe("failed");
      expect(models).toEqual(["deepseek-v4-pro"]);
    }
  });

  it("does not replay a request after opaque thinking even if a late error says overloaded", async () => {
    const models: string[] = [];
    const provider: ModelProvider = {
      id: "gateway",
      type: "anthropic-compatible",
      capabilities,
      async *chat(input) {
        models.push(input.model);
        yield { type: "redacted_thinking", data: "opaque-fixture", blockIndex: 0 };
        throw new ProviderError("OVERLOADED", "late overload", { retryable: false });
      },
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "diagnose the data",
      interaction,
      { disableStatusBar: true },
    );
    expect((await loop.run()).status).toBe("failed");
    expect(models).toEqual(["deepseek-v4-pro"]);
    expect(loop.isSessionCostKnown()).toBe(false);
  });

  it("keeps a locked DeepSeek model when its provider is unavailable", async () => {
    const modelsSeen: string[] = [];
    const provider: ModelProvider = {
      id: "test-provider",
      type: "openai-compatible",
      capabilities,
      async *chat(input) {
        modelsSeen.push(input.model);
        yield { type: "error", error: new Error("HTTP 503 upstream temporarily unavailable") };
      },
    };
    const loop = agentLoops.initialize(
      cwd,
      createConfig(),
      provider,
      "summarize the data",
      interaction,
      { disableStatusBar: true, modelOverride: "deepseek-v4-pro" },
    );

    const outcome = await loop.run();

    expect(outcome.status).toBe("failed");
    expect(modelsSeen).toEqual(["deepseek-v4-pro"]);
  });

  it("ignores a late tool call from a provider that does not honor cancellation", async () => {
    let releaseProvider: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const providerStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const providerReleased = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const chat: ModelProvider["chat"] & {
      mock: { calls: Parameters<ModelProvider["chat"]>[] };
    } = vi.fn<ModelProvider["chat"]>(async function*(input) {
      markStarted?.();
      await providerReleased;
      expect(input.abortSignal?.aborted).toBe(true);
      yield {
        type: "tool_call",
        toolCall: {
          id: "late_write",
          name: "write_file",
          arguments: JSON.stringify({
            path: "late.txt",
            content: "must never be written",
          }),
        },
      };
      yield { type: "done" };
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
      "create a file after a delayed response",
      interaction,
      { disableStatusBar: true, nonInteractive: true },
    );

    const running = loop.run();
    await providerStarted;
    loop.abort("immediate");
    releaseProvider?.();
    const outcome = await running;

    expect(outcome.status).toBe("aborted");
    expect(chat).toHaveBeenCalledTimes(1);
    expect(existsSync(join(cwd, "late.txt"))).toBe(false);
  });
});
