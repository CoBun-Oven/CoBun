import { ConfigSchema } from "@cobun-oven/config";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type http from "http";
import {
  formatScreenReaderHeader,
  formatTerminalRunSummary,
  ReplController,
  shouldUseFullscreenTui,
} from "./ReplController.js";

describe("ReplController Instantiation and Completer Tests", () => {
  const temporaryDirectories: string[] = [];

  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  const mockConfig = ConfigSchema.parse({
    language: "en",
    permissions: { mode: "strict" },
    models: {
      default: "gpt-4",
      planner: "planner-model",
      coder: "coder-model",
      reviewer: "reviewer-model",
      fast: "fast-model",
    },
    autocomplete: { enabled: false },
    session: { store: "jsonl", path: ".cobun/test-sessions" },
  });

  const mockProvider = {
    type: "openai" as const,
    capabilities: {
      streaming: true,
      toolCalls: true,
      jsonMode: true,
      thinking: false,
      vision: false,
      promptCaching: false,
    },
    id: "openai",
    chat: vi.fn(),
  };

  const mockInteraction = {
    askApproval: vi.fn(),
    showText: vi.fn(),
    showDiff: vi.fn(),
  };

  it("routes screen-reader sessions to the line-oriented terminal", () => {
    const interactive = {
      stdinIsTty: true,
      hasRawMode: true,
      direct: false,
      webUiOnly: false,
      accessibility: "standard" as const,
    };
    expect(shouldUseFullscreenTui(interactive)).toBe(true);
    expect(
      shouldUseFullscreenTui({
        ...interactive,
        accessibility: "screen-reader",
      }),
    ).toBe(false);
    expect(shouldUseFullscreenTui({ ...interactive, direct: true })).toBe(
      false,
    );
    expect(shouldUseFullscreenTui({ ...interactive, stdinIsTty: false })).toBe(
      false,
    );
  });

  it("formats a stable screen-reader header without ANSI controls", () => {
    const header = formatScreenReaderHeader(
      "sess_1234567890",
      "deepseek-v4-pro",
      "C:/repo",
      "v1.6.0",
    );
    expect(header).toContain("Session: sess_123");
    expect(header).toContain("Model: deepseek-v4-pro");
    expect(header).not.toMatch(/\x1b/);
  });

  it("shows verification evidence and labels file counts as session totals", () => {
    expect(formatTerminalRunSummary({
      status: "completed",
      sessionId: "session",
      attempts: 1,
      receipt: {
        modifiedFiles: ["src/main.ts"],
        verification: "not_run",
        usage: { inputTokens: 20, cacheReadTokens: 0, outputTokens: 10 },
        cost: { known: false, usd: null },
      },
    }, "en")).toBe("✔ Completed · 1 modified file in session · Verification not run");
  });

  it("distinguishes passing project checks from missing deliverables", () => {
    const message = formatTerminalRunSummary({
      status: "failed",
      sessionId: "session",
      attempts: 2,
      error: { code: "verification_failed", message: "Missing report.json" },
      receipt: {
        modifiedFiles: ["ledger.json"],
        verification: "passed",
        delivery: { confirmed: ["ledger.json"], outstanding: ["report.json"] },
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
        cost: { known: true, usd: 0 },
      },
    }, "en");
    expect(message).toContain("Required files verified 1/2");
    expect(message).toContain("Checks passed, delivery incomplete");
    expect(message).not.toContain("Verification passed");
  });

  it("distinguishes a paused run from success", () => {
    expect(formatTerminalRunSummary({
      status: "aborted",
      sessionId: "session",
      attempts: 2,
      reason: "iteration_limit",
      message: "Resume the session to continue.",
    }, "en")).toBe("● Paused · Resume the session to continue.");
  });

  it("should instantiate ReplController successfully", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-repl-controller-"));
    temporaryDirectories.push(cwd);
    const controller = new ReplController(
      cwd,
      mockConfig,
      mockProvider,
      mockInteraction as any,
      false,
      true,
    );
    expect(controller).toBeDefined();
    expect(controller.start).toBeDefined();
  });

  it("protects the autocomplete bridge with a discovery token", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-autocomplete-server-"));
    temporaryDirectories.push(cwd);
    const controller = new ReplController(
      cwd,
      {
        ...mockConfig,
        autocomplete: { ...mockConfig.autocomplete, enabled: true },
      },
      mockProvider,
      mockInteraction as any,
    );
    const server = (
      controller as unknown as { startAutocompleteServer(): http.Server }
    ).startAutocompleteServer();
    if (!server.listening) {
      await new Promise<void>((resolve) => server.once("listening", resolve));
    }

    const endpointPath = join(cwd, ".cobun", "autocomplete.json");
    expect(existsSync(endpointPath)).toBe(true);
    const endpoint = JSON.parse(readFileSync(endpointPath, "utf8")) as {
      port: number;
      token: string;
    };
    const url = `http://127.0.0.1:${endpoint.port}/autocomplete`;

    expect((await fetch(url, { method: "POST" })).status).toBe(401);
    expect(
      (
        await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${endpoint.token}`,
            Origin: "https://attacker.invalid",
          },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${endpoint.token}`,
            "Content-Type": "text/plain",
          },
          body: "{}",
        })
      ).status,
    ).toBe(415);

    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(existsSync(endpointPath)).toBe(false);
  });
});

it("unwinds acquired loop and process hooks when MCP startup fails, then permits retry", async () => {
  const { AgentLoop } = await import("@cobun-oven/core");
  const { DEFAULT_CONFIG } = await import("@cobun-oven/config");
  const { createProviderFromConfig } = await import("./ProviderFactory.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-runtime-unwind-"));
  const before = process.listenerCount("SIGINT");
  const original = AgentLoop.prototype.initializeMcp;
  const dispose = vi.spyOn(AgentLoop.prototype, "dispose");
  try {
    AgentLoop.prototype.initializeMcp = async () => {
      throw new Error("fixture MCP failure");
    };
    for (let attempt = 1; attempt <= 2; attempt++) {
      const config = structuredClone(DEFAULT_CONFIG);
      const controller = new ReplController(
        cwd,
        config,
        createProviderFromConfig(config),
        {
          askApproval: async () => false,
          showText: () => {},
          showDiff: async () => {},
        },
        false,
        true,
        { open: false },
      );
      await expect(controller.start()).rejects.toThrow("fixture MCP failure");
      expect(process.listenerCount("SIGINT")).toBe(before);
      expect(dispose).toHaveBeenCalledTimes(attempt);
    }
  } finally {
    AgentLoop.prototype.initializeMcp = original;
    dispose.mockRestore();
    rmSync(cwd, { recursive: true, force: true });
  }
});
