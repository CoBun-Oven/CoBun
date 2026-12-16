import {
  mockModule,
  afterEach,
  describe,
  it,
  expect,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";

import { Prompt } from "@cobun-oven/tui";
import { AgentLoop, eventBus, type AgentLoopRunOutcome } from "@cobun-oven/core";
import { applyPermissionModePreset, ConfigSchema, ProviderProfileStore } from "@cobun-oven/config";
import { runUpdate } from "../commands/update.js";
import { startCoBunWebUi, stopCoBunWebUi } from "./webui/index.js";

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { execFileSync } from "child_process";
import { agentRunRevision, AgentRunStore, SessionManager } from "@cobun-oven/session";

const launch = vi.fn<typeof import("./webui/WebUiBrowserLauncher.js").openAuthenticatedWebUi>();
await mockModule(import.meta.resolve("./webui/WebUiBrowserLauncher.js"), async (loadOriginal) => ({
  ...(await loadOriginal()),
  openAuthenticatedWebUi: launch,
}));
const { BUILTIN_SLASH_COMMANDS, CommandRouter } = await import("./CommandRouter.js");

const emptyCandidates = () => ({
  commands: [],
  commandDetails: [],
  files: [],
  symbols: [],
  sessions: [],
});

describe("CommandRouter Unit Tests", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const mockConfig = ConfigSchema.parse({
    provider: { default: "openai" },
    language: "en",
    permissions: { mode: "strict" },
    models: { default: "gpt-4" },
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

  const mockLoop = {
    getConfig: () => mockConfig,
    getModelOverride: () => undefined,
    getHistory: () => [],
    sessionManager: { getActiveSession: () => undefined },
    getCheckpoints: () => [],
    getRelevantFiles: () => [],
    addRelevantFilePublic: vi.fn(),
    setUserInteraction: vi.fn(),
  };

  const mockTui = {
    isActive: true,
    addSystemMessage: vi.fn(),
    addLog: vi.fn(),
    addUserMessage: vi.fn(),
    abortActiveRunnable: vi.fn(() => false),
    hasActiveRunnable: vi.fn(() => false),
    syncFromLoop: vi.fn(),
    setPermissionsMode: vi.fn(),
    setCandidates: vi.fn(),
  };

  const mockInteraction = {
    askApproval: vi.fn(),
    showText: vi.fn(),
    showDiff: vi.fn(),
  };

  const localState = { lastSessionId: "123", lastModel: "gpt-4" };

  it("routes MCP text as input and reports unavailable or invalid prompts without dispatch", async () => {
    type Args = ConstructorParameters<typeof CommandRouter>;
    const expandMcpPrompt = vi.fn(async () => "/clear");
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      mockProvider,
      vi.fn(),
      {
        ...mockLoop,
        expandMcpPrompt,
        listMcpPrompts: () => [
          {
            serverName: "docs",
            prompt: { name: "search", arguments: [{ name: "query", required: true }] },
          },
        ],
      } as unknown as Args[4],
      mockTui as unknown as Args[5],
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as unknown as Args[11],
    );
    for (const command of ["/mcp__docs__search", "/mcp__docs__missing"]) {
      const result = await router.route(command, "web");
      expect(result.error).toBeTruthy();
      expect(result.processed).toBe(true);
    }
    expect(expandMcpPrompt).not.toHaveBeenCalled();
    expect(await router.route("/mcp__docs__search user guide", "web")).toMatchObject({
      processed: false,
      input: "/clear",
    });
    expect(expandMcpPrompt).toHaveBeenCalledWith("docs", "search", { query: "user guide" });
    expandMcpPrompt.mockRejectedValueOnce(Error("password=SECRET_VALUE"));
    const result = await router.route("/mcp__docs__search example", "web");
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain("SECRET_VALUE");
  });

  it("keeps explicit web steering out of a multi-agent follow-up queue", () => {
    type Args = ConstructorParameters<typeof CommandRouter>;
    const enqueueUserInput = vi.fn();
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      mockProvider,
      vi.fn(),
      { ...mockLoop, enqueueUserInput } as unknown as Args[4],
      { ...mockTui, hasActiveRunnable: () => true } as unknown as Args[5],
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as unknown as Args[11],
      true,
    );
    const release = router.beginTerminalRun();
    try {
      const input = { action: "enqueue", prompt: "Check the tests" } as const;
      expect(router["updateWebUiInputQueue"]({ ...input, attachments: [], mode: "steer" }).ok).toBe(
        false,
      );
      expect(enqueueUserInput).not.toHaveBeenCalled();
      expect(router["updateWebUiInputQueue"]({ ...input, attachments: [], mode: "follow_up" }).ok)
        .toBe(true);
      expect(enqueueUserInput).toHaveBeenCalledTimes(1);
    } finally {
      release?.();
    }
  });

  it("includes the CoBun Web UI command in built-in slash commands", () => {
    expect(BUILTIN_SLASH_COMMANDS).toContain("/webui");
    expect(BUILTIN_SLASH_COMMANDS).toContain("/language");
  });

  it("accepts effort for the active model only and resets it on Auto", async () => {
    type Args = ConstructorParameters<typeof CommandRouter>;
    const setTaskEffort = vi.fn();
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      {
        ...mockProvider,
        capabilities: {
          ...mockProvider.capabilities,
          thinking: true,
          reasoningEfforts: ["low", "high"],
        },
      },
      vi.fn(),
      { ...mockLoop, setTaskEffort } as unknown as Args[4],
      mockTui as unknown as Args[5],
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as unknown as Args[11],
    );
    const reasoning = { provider: "openai", model: "__auto__", effort: "high" } as const;
    for (const choice of [
      { ...reasoning, model: "stale" },
      { ...reasoning, provider: "other" },
      { ...reasoning, effort: "max" as const },
    ]) {
      expect((await router["updateWebUiSettings"]({ reasoning: choice })).ok).toBe(false);
    }
    expect(setTaskEffort).not.toHaveBeenCalled();
    expect((await router["updateWebUiSettings"]({ reasoning })).ok).toBe(true);
    expect(setTaskEffort).toHaveBeenCalledWith("high");
    await router["updateWebUiSettings"]({ reasoning: { ...reasoning, effort: "auto" } });
    expect(setTaskEffort).toHaveBeenCalledWith(undefined);
  });

  it("holds the shared execution slot while applying settings and releases it on failure", async () => {
    type Args = ConstructorParameters<typeof CommandRouter>;
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      mockProvider,
      vi.fn(),
      mockLoop as unknown as Args[4],
      mockTui as unknown as Args[5],
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as unknown as Args[11],
    );
    let rejectSettings = (error: Error): void => {
      throw error;
    };
    const pending = new Promise<{ ok: boolean }>((_, reject) => {
      rejectSettings = reject;
    });
    const settings = router as unknown as {
      applyWebUiSettings: () => Promise<{ ok: boolean }>;
    };
    const apply = vi.spyOn(settings, "applyWebUiSettings").mockReturnValue(pending);
    const first = router["updateWebUiSettings"]({ language: "zh" });
    expect(router.beginTerminalRun()).toBeUndefined();
    await expect(router["updateWebUiSettings"]({ language: "en" })).resolves.toMatchObject({
      ok: false,
    });
    expect(apply).toHaveBeenCalledOnce();
    rejectSettings(new Error("settings write failed"));
    await expect(first).rejects.toThrow("settings write failed");
    const release = router.beginTerminalRun();
    expect(release).toBeTypeOf("function");
    release?.();
  });
  it.each(["/VERIFIED-CHANGE target", "/WORKFLOW\trun verified-change target"])(
    "rejects workflow images before routing %s",
    async (prompt) => {
      type RouterArgs = ConstructorParameters<typeof CommandRouter>;
      const router = new CommandRouter(
        process.cwd(),
        ConfigSchema.parse({}),
        {
          ...mockProvider,
          capabilities: { vision: true },
        } as unknown as RouterArgs[2],
        vi.fn(),
        mockLoop as unknown as RouterArgs[4],
        mockTui as unknown as RouterArgs[5],
        true,
        () => ({
          commands: [],
          commandDetails: [],
          files: [],
          symbols: [],
          sessions: [],
        }),
        vi.fn(),
        () => localState,
        vi.fn(),
        mockInteraction as unknown as RouterArgs[11],
      );
      const route = vi.spyOn(router, "route");
      const bridge = router as unknown as {
        submitWebPrompt(
          prompt: string,
          attachments: Array<{
            id: string;
            name: string;
            mediaType: string;
            data: string;
            size: number;
          }>,
        ): Promise<{ ok: boolean; message?: string }>;
      };
      const result = await bridge.submitWebPrompt(prompt, [
        {
          id: "att-image",
          name: "image.png",
          mediaType: "image/png",
          data: "AA==",
          size: 1,
        },
      ]);
      expect(result.ok).toBe(false);
      expect(result.message).toContain("text input only");
      expect(route).not.toHaveBeenCalled();
      expect(router.isWebUiBusy()).toBe(false);
    },
  );

  it("prints the Web UI URL without waiting for remote model discovery", async () => {
    launch.mockReset().mockResolvedValue(true);
    const config = ConfigSchema.parse({
      provider: { default: "gateway" },
      providers: {
        gateway: {
          type: "openai-compatible",
          baseUrl: "https://gateway.example/v1",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["model-a"],
        },
      },
      models: { default: "model-a" },
    });
    const tui = { ...mockTui, addSystemMessage: vi.fn() };
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "gateway" },
      vi.fn(),
      { ...mockLoop, getConfig: () => config } as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const refresh = vi
      .spyOn(router as any, "refreshProviderModels")
      .mockReturnValue(new Promise<boolean>(() => {}));

    try {
      await expect(router.route("/webui 0")).resolves.toMatchObject({
        processed: true,
      });
      expect(tui.addSystemMessage).toHaveBeenCalledWith(
        expect.stringContaining("CoBun Web UI started"),
        false,
        expect.objectContaining({
          label: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/$/),
          url: expect.stringContaining("#token="),
        }),
      );
      expect(refresh).toHaveBeenCalledWith("gateway", { timeoutMs: 2500 });
      expect(launch).toHaveBeenCalledTimes(1);
      await router.route("/webui 0 --open");
      const authenticatedUrl = launch.mock.calls[0]?.[0];
      expect(authenticatedUrl).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/#token=[A-Za-z0-9_-]+$/,
      );
      expect(tui.addSystemMessage.mock.calls[0]?.[2]?.url).toBe(
        authenticatedUrl,
      );
      await router.route("/webui 0 --open --no-open");
      expect(launch).toHaveBeenCalledTimes(2);
      await router.route("/webui 0 --no-open");
      expect(launch).toHaveBeenCalledTimes(2);

      launch.mockResolvedValue(false);
      await router.route("/webui 0 --open");
      expect(launch).toHaveBeenLastCalledWith(authenticatedUrl);
      expect(tui.addSystemMessage).toHaveBeenCalledWith(
        expect.stringContaining("Open the workspace link above"),
        false,
      );
      // A failed desktop launch must leave the same authenticated server alive.
      const response = await fetch(new URL("/", authenticatedUrl));
      expect(response.status).toBe(200);
    } finally {
      await stopCoBunWebUi();
    }
  });

  it("switches and persists the project language from /language", async () => {
    const config = ConfigSchema.parse({ ...mockConfig, language: "en" });
    const saveState = vi.fn();
    const router = new CommandRouter(
      process.cwd(),
      config,
      mockProvider,
      vi.fn(),
      { ...mockLoop, getConfig: () => config } as any,
      mockTui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );

    await expect(router.route("/language zh-Hant")).resolves.toEqual({
      shouldExit: false,
      processed: true,
    });
    expect(config.language).toBe("zh-TW");
    expect(saveState).toHaveBeenCalledWith({ language: "zh-TW" });
    expect(mockTui.addSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining("繁體中文"),
      false,
    );
  });

  it("routes /update to the CoBun CLI updater", async () => {
    const updateCoBun = vi.fn(
      async (
        ...args: Parameters<typeof runUpdate>
      ): Promise<Awaited<ReturnType<typeof runUpdate>>> => {
        args[2]?.beforeInstall?.();
        args[2]?.afterInstall?.();
        return {
          check: {
            currentVersion: args[0],
            latestVersion: "0.2.0",
            updateAvailable: true,
            installation: "cli",
            releaseUrl: "https://github.com/CoBun-Oven/CoBun/releases/tag/v0.2.0",
          },
          installed: true,
          restartRequired: true,
          channel: "stable",
        };
      },
    );
    const tui = {
      ...mockTui,
      stop: vi.fn(),
      start: vi.fn(),
      setCoBunUpdateAvailable: vi.fn(),
      setCoBunRestartRequired: vi.fn(),
    };
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      mockProvider,
      vi.fn(),
      mockLoop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
      updateCoBun,
    );

    await expect(router.route("/update")).resolves.toMatchObject({
      processed: true,
    });

    expect(updateCoBun).toHaveBeenCalledOnce();
    expect(tui.stop).toHaveBeenCalledOnce();
    expect(tui.start).toHaveBeenCalledOnce();
    expect(tui.setCoBunUpdateAvailable).toHaveBeenCalledWith(false);
    expect(tui.setCoBunRestartRequired).toHaveBeenCalledWith(true);
  });

  it("keeps Web UI /update non-blocking and check-only", async () => {
    const updateCoBun = vi.fn(
      async (
        ...args: Parameters<typeof runUpdate>
      ): Promise<Awaited<ReturnType<typeof runUpdate>>> => ({
        check: {
          currentVersion: args[0],
          latestVersion: "0.2.0",
          updateAvailable: true,
          installation: "cli",
          releaseUrl: "https://github.com/CoBun-Oven/CoBun/releases/tag/v0.2.0",
        },
        installed: false,
        restartRequired: false,
        channel: "stable",
      }),
    );
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      mockProvider,
      vi.fn(),
      mockLoop as any,
      { ...mockTui, hasActiveRunnable: vi.fn(() => false) } as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
      updateCoBun,
    );
    const submitWebPrompt = (
      router as unknown as {
        submitWebPrompt(prompt: string): Promise<{ ok: boolean }>;
      }
    ).submitWebPrompt.bind(router);

    await expect(submitWebPrompt("/update")).resolves.toEqual({ ok: true });
    expect(updateCoBun).toHaveBeenCalledWith(
      expect.any(String),
      { check: true },
      expect.any(Object),
    );
  });

  it("maps Mission Control recipes to fixed single and multi-agent modes", async () => {
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      mockProvider,
      vi.fn(),
      {
        ...mockLoop,
        getGoal: () => "Keep existing API",
        getTaskPlan: () => undefined,
      } as unknown as ConstructorParameters<typeof CommandRouter>[4],
      { ...mockTui, hasActiveRunnable: vi.fn(() => false) } as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const submitWebPrompt = vi.fn(async () => ({ ok: true }));
    const taskBridge = router as unknown as {
      submitWebPrompt: typeof submitWebPrompt;
      startWebUiTask(action: {
        action: "plan" | "parallel-improve";
      }): Promise<{ ok: boolean }>;
    };
    taskBridge.submitWebPrompt = submitWebPrompt;

    await expect(
      taskBridge.startWebUiTask({ action: "plan" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      taskBridge.startWebUiTask({ action: "parallel-improve" }),
    ).resolves.toEqual({ ok: true });

    expect(submitWebPrompt).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("recoverable execution plan"),
      [],
      "single",
      expect.objectContaining({ turnId: expect.any(String) }),
    );
    expect(submitWebPrompt).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("isolated multi-agent"),
      [],
      "multi",
      expect.objectContaining({
        recipe: true,
        turnId: expect.any(String),
        title: "Keep existing API",
      }),
    );
  });

  it("creates and resumes sessions through the Web UI bridge", async () => {
    const history = [{ role: "user", content: [{ type: "text", text: "hi" }] }];
    const loop = {
      ...mockLoop,
      getSessionId: vi.fn(() => "session-existing"),
      startNewSession: vi.fn(() => "session-new"),
      resumeSession: vi.fn(() => true),
      getHistory: vi.fn(() => history),
    };
    const tui = {
      ...mockTui,
      hasActiveRunnable: vi.fn(() => false),
      loadHistory: vi.fn(),
    };
    const saveState = vi.fn();
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      mockProvider,
      vi.fn(),
      loop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );
    const updateSession = (
      router as unknown as {
        updateWebUiSession(action: {
          action: "new" | "resume";
          sessionId?: string;
        }): Promise<{ ok: boolean }>;
      }
    ).updateWebUiSession.bind(router);

    await expect(updateSession({ action: "new" })).resolves.toEqual({
      ok: true,
    });
    await expect(
      updateSession({ action: "resume", sessionId: "session-existing" }),
    ).resolves.toEqual({ ok: true });

    expect(loop.startNewSession).toHaveBeenCalledWith("openai", "gpt-4");
    expect(loop.resumeSession).toHaveBeenCalledWith("session-existing");
    expect(tui.loadHistory).toHaveBeenNthCalledWith(1, []);
    expect(tui.loadHistory).toHaveBeenNthCalledWith(2, history);
    expect(saveState).toHaveBeenCalledWith({
      lastSessionId: "session-new",
      lastProvider: "openai",
      lastModel: "gpt-4",
    });
  });

  it("starts a Task with the last composer account and restores the original account on resume", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "provider-a" },
      providers: Object.fromEntries(["provider-a", "provider-b"].map(id => [id, {
        type: "openai-compatible",
        apiKey: "fixture",
        disablePreheat: true,
        models: ["shared-model"],
      }])),
      models: { default: "shared-model" },
    });
    const loop = {
      ...mockLoop,
      sessionManager: {
        getActiveSession: () => ({ provider: "provider-a", model: "shared-model" }),
      },
      setModelOverride: vi.fn(),
      setProvider: vi.fn(),
    };
    const store = new ProviderProfileStore();
    const previous = store.read().recentConversationModel;
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "provider-a" },
      vi.fn(),
      loop as unknown as ConstructorParameters<typeof CommandRouter>[4],
      mockTui as unknown as ConstructorParameters<typeof CommandRouter>[5],
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as unknown as ConstructorParameters<typeof CommandRouter>[11],
      false,
    );
    try {
      store.setConversationModel("recentConversationModel", {
        provider: "provider-b",
        model: "shared-model",
      });
      await router.restoreConversationModel(true);
      expect(config.provider.default).toBe("provider-b");
      await router.restoreConversationModel(false);
      expect(config.provider.default).toBe("provider-a");
      expect(store.read().recentConversationModel?.provider).toBe("provider-b");
    } finally {
      store.setConversationModel("recentConversationModel", previous ?? null);
    }
  });

  it("archives, restores, and deletes inactive Web UI sessions", async () => {
    const setSessionArchived = vi.fn(() => true);
    const deleteSession = vi.fn();
    const resumeSession = vi.fn(() => true);
    const loop = {
      ...mockLoop,
      getSessionId: vi.fn(() => "session-active"),
      getSessions: vi.fn(() => [{ id: "session-other" }]),
      resumeSession,
      setSessionArchived,
      deleteSession,
    };
    const tui = {
      ...mockTui,
      hasActiveRunnable: vi.fn(() => false),
      loadHistory: vi.fn(),
    };
    const router = new CommandRouter(
      process.cwd(),
      mockConfig,
      mockProvider,
      vi.fn(),
      loop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const updateSession = (
      router as unknown as {
        updateWebUiSession(action: {
          action: "archive" | "restore" | "delete";
          sessionId: string;
        }): Promise<{ ok: boolean }>;
      }
    ).updateWebUiSession.bind(router);

    await expect(
      updateSession({ action: "archive", sessionId: "session-other" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      updateSession({ action: "restore", sessionId: "session-other" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      updateSession({ action: "delete", sessionId: "session-other" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      updateSession({ action: "archive", sessionId: "session-active" }),
    ).resolves.toEqual({ ok: true });
    expect(resumeSession).toHaveBeenCalledWith("session-other");

    expect(setSessionArchived).toHaveBeenNthCalledWith(
      1,
      "session-other",
      true,
    );
    expect(setSessionArchived).toHaveBeenNthCalledWith(
      2,
      "session-other",
      false,
    );
    expect(deleteSession).toHaveBeenCalledWith("session-other");
  });

  it("serializes terminal turns while a Web UI turn owns the agent loop", async () => {
    let finishWebRun: (() => void) | undefined;
    const loop = {
      ...mockLoop,
      prepareUserTurn: vi.fn(),
      prepareNextQueuedUserTurn: vi.fn(() => undefined),
      getSessionId: () => "session-web",
      run: vi.fn(
        () =>
          new Promise<AgentLoopRunOutcome>((resolve) => {
            finishWebRun = () =>
              resolve({
                status: "completed",
                sessionId: "session-web",
                attempts: 1,
              });
          }),
      ),
    };
    const tui = {
      ...mockTui,
      hasActiveRunnable: vi.fn(() => false),
      setActiveRunnable: vi.fn(),
      finishAttempt: vi.fn(),
    };
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      loop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const submitWebPrompt = (
      router as unknown as {
        submitWebPrompt(
          prompt: string,
          attachments: unknown[],
          mode: "default",
        ): Promise<{ ok: boolean }>;
      }
    ).submitWebPrompt.bind(router);

    const pendingWebTurn = submitWebPrompt("long browser task", [], "default");
    await vi.waitFor(() => expect(loop.run).toHaveBeenCalledOnce());
    expect(loop.prepareUserTurn).toHaveBeenCalledWith("long browser task", [], undefined);

    expect(router.isWebUiBusy()).toBe(true);
    expect(router.beginTerminalRun()).toBeUndefined();
    expect(tui.addUserMessage).toHaveBeenCalledWith("long browser task");

    finishWebRun?.();
    await expect(pendingWebTurn).resolves.toEqual({ ok: true, status: "completed" });

    const releaseTerminalRun = router.beginTerminalRun();
    expect(releaseTerminalRun).toBeTypeOf("function");
    releaseTerminalRun?.();
  });

  it("reports a queued web turn failure independently of the preceding successful turn", async () => {
    type Args = ConstructorParameters<typeof CommandRouter>;
    const events = vi.spyOn(eventBus, "emitEvent");
    const run = vi.fn<() => Promise<AgentLoopRunOutcome>>()
      .mockResolvedValueOnce({ status: "completed", sessionId: "session-web", attempts: 1 })
      .mockRejectedValueOnce(new Error("Queued turn failed before returning an outcome."));
    const loop = {
      ...mockLoop,
      prepareUserTurn: vi.fn(),
      prepareNextQueuedUserTurn: vi.fn(() => ({ text: "follow-up" })),
      getSessionId: () => "session-web",
      run,
    };
    const tui = { ...mockTui, setActiveRunnable: vi.fn(), finishAttempt: vi.fn() };
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      loop as unknown as Args[4],
      tui as unknown as Args[5],
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as unknown as Args[11],
      false,
    );

    const result = await router["submitWebPrompt"]("first turn");
    expect(result).toMatchObject({ ok: false, status: "failed" });
    const start = events.mock.calls.find(([name]) => name === "ui_turn_started");
    expect(start?.[1]).toMatchObject({ source: "web", prompt: "follow-up" });
    expect(events).toHaveBeenCalledWith("ui_turn_completed", {
      turnId: (start![1] as { turnId: string }).turnId,
      source: "web",
      status: result.status,
      message: result.message,
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(tui.finishAttempt).toHaveBeenCalledTimes(2);
    expect(router.isWebUiBusy()).toBe(false);
  });

  it("replays the executor's aborted workflow receipt after the web host restarts", async () => {
    type Args = ConstructorParameters<typeof CommandRouter>;
    const cwd = mkdtempSync(join(tmpdir(), "cobun-aborted-workflow-"));
    const sessionId = "sess-workflow-abort-001";
    const run = vi.fn(async () => ({
      status: "aborted",
      message: "Stopped",
      sessionId,
      attempts: 1,
    }));
    const loop = {
      ...mockLoop,
      getSessionId: () => sessionId,
      prepareUserTurn: vi.fn(),
      invalidateSkillsCache: vi.fn(),
      run,
    };
    const router = new CommandRouter(
      cwd,
      mockConfig,
      mockProvider,
      vi.fn(),
      loop as unknown as Args[4],
      { ...mockTui, setActiveRunnable: vi.fn(), finishAttempt: vi.fn() } as unknown as Args[5],
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as unknown as Args[11],
      false,
    );
    const turnId = "aborted-workflow-001";
    const open = async () => {
      const { url } = await startCoBunWebUi({
        cwd,
        config: mockConfig,
        port: 0,
        open: false,
        loop,
        submitPrompt: prompt => router["submitWebPrompt"](prompt),
      });
      const base = new URL(url);
      const headers = {
        Authorization: "Bearer " + new URLSearchParams(base.hash.slice(1)).get("token"),
      };
      return {
        submit: () => fetch(base.origin + "/api/chat", {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, turnId, prompt: "/staged-check" }),
        }),
        receipt: async () =>
          (await fetch(base.origin + "/api/turn?turnId=" + turnId, { headers })).json(),
      };
    };
    try {
      mkdirSync(join(cwd, ".cobun", "commands"), { recursive: true });
      writeFileSync(
        join(cwd, ".cobun", "commands", "staged-check.md"),
        [
          "---",
          "stages:",
          "  - id: one",
          "    title: One",
          "    prompt: Inspect",
          "    artifacts: [one.md]",
          "  - id: two",
          "    title: Two",
          "    prompt: Verify",
          "    artifacts: [two.md]",
          "---",
          "Run the checks.",
        ].join("\n"),
      );
      const first = await open();
      expect((await first.submit()).status).toBe(202);
      await vi.waitFor(async () =>
        expect(await first.receipt()).toMatchObject({ status: "aborted" })
      );
      await stopCoBunWebUi();
      const next = await open();
      const replay = await next.submit();
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ replayed: true, turnId, status: "aborted" });
      expect(run).toHaveBeenCalledOnce();
    } finally {
      await stopCoBunWebUi();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("resumes a persisted child session and closes its durable lifecycle", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-web-resume-"));
    let finishRun: ((outcome: AgentLoopRunOutcome) => void) | undefined;
    const child = {
      prepareUserTurn: vi.fn(),
      run: vi.fn(
        () =>
          new Promise<AgentLoopRunOutcome>((resolve) => {
            finishRun = resolve;
          }),
      ),
      getSessionCost: vi.fn(() => 0.2),
      dispose: vi.fn(async () => undefined),
      abort: vi.fn(),
      enqueueUserInput: vi.fn(),
    };
    vi.spyOn(AgentLoop, "initialize").mockReturnValue(child as never);
    const store = new AgentRunStore(cwd);
    store.initialize();
    const persistedSession = new SessionManager(
      cwd,
      ".cobun/agent-sessions",
    ).startNewSession("openai", "coder-model");
    const run = store.createRun({
      task: "Recover delegated work",
      budgetUsd: 2,
    });
    const agent = store.addAgent(run.id, {
      role: "coder:1",
      task: "Finish the implementation",
      workspace: "main",
      model: "coder-model",
      budgetUsd: 1,
      access: { mode: "write", scopes: ["workspace"] },
    });
    store.updateAgent(run.id, agent.id, {
      status: "failed",
      sessionId: persistedSession.id,
      error: "Previous process exited.",
    });
    store.finishRun(run.id, "failed");
    const tui = {
      ...mockTui,
      hasActiveRunnable: vi.fn(() => false),
      setActiveRunnable: vi.fn(),
      finishAttempt: vi.fn(),
    };
    const recordTeamReply = vi.fn();
    const router = new CommandRouter(
      cwd,
      mockConfig,
      mockProvider,
      vi.fn(),
      {
        ...mockLoop,
        getSessionId: () => "parent",
        recordTeamReply,
        prepareNextQueuedUserTurn: () => undefined,
      } as never,
      tui as never,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as never,
      false,
    );
    const resume = () =>
      router["startWebUiTask"]({
        action: "resume-agent",
        runId: run.id,
        agentId: agent.id,
        revision: agentRunRevision(store.getRun(run.id)!),
      }, "recovery_turn_" + recordTeamReply.mock.calls.length);

    try {
      child.prepareUserTurn.mockImplementationOnce(() => {
        throw Error("fixture resume failure");
      });
      let finishCleanup!: () => void;
      child.dispose.mockImplementationOnce(() => new Promise<undefined>((_resolve, reject) => {
        finishCleanup = () => reject(Error("fixture cleanup failure"));
      }));
      const failed = resume();
      expect(router.beginTerminalRun()).toBeUndefined();
      finishCleanup();
      const outcome = await failed;
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain("fixture resume failure");
      expect(outcome.message).toContain("fixture cleanup failure");
      const completed = resume();
      expect(child.prepareUserTurn).toHaveBeenCalledWith(
        expect.stringContaining("Finish the implementation"),
      );
      expect(router.isWebUiBusy()).toBe(true);
      finishRun?.({
        status: "completed",
        sessionId: persistedSession.id,
        attempts: 1,
      });
      expect(await completed).toMatchObject({ ok: true, status: "completed" });
      expect(recordTeamReply).toHaveBeenCalledWith(
        "recovery_turn_0",
        expect.stringContaining("fixture cleanup failure"),
      );
      expect(recordTeamReply).toHaveBeenCalledWith(
        "recovery_turn_1",
        expect.stringContaining("Child task completed"),
      );
      await vi.waitFor(() => {
        expect(store.getRun(run.id)).toMatchObject({
          status: "completed",
          agents: [
            expect.objectContaining({ status: "completed", costUsd: 0.2 }),
          ],
        });
        expect(router.isWebUiBusy()).toBe(false);
      });
      expect(child.dispose).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("returns structured agent failures to the Web UI", async () => {
    const loop = {
      ...mockLoop,
      prepareUserTurn: vi.fn(),
      getSessionId: () => "session-failed",
      run: vi.fn(async (): Promise<AgentLoopRunOutcome> => ({
        status: "failed",
        sessionId: "session-failed",
        attempts: 1,
        error: {
          code: "provider_error",
          message: "Provider rejected the request.",
        },
      })),
    };
    const tui = {
      ...mockTui,
      hasActiveRunnable: vi.fn(() => false),
      setActiveRunnable: vi.fn(),
      finishAttempt: vi.fn(),
    };
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      loop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const result = await (
      router as unknown as {
        submitWebPrompt(prompt: string): Promise<{
          ok: boolean;
          message?: string;
        }>;
      }
    ).submitWebPrompt("request with a bad credential");

    expect(result).toEqual({
      ok: false,
      status: "failed",
      message: "Provider rejected the request.",
    });
    expect(router.isWebUiBusy()).toBe(false);
  });

  it("lets the Web UI stop a turn started in the terminal", () => {
    const tui = {
      ...mockTui,
      abortActiveRunnable: vi.fn(() => true),
    };
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      mockLoop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const release = router.beginTerminalRun();
    const result = (
      router as unknown as {
        cancelWebPrompt(): { ok: boolean; message?: string };
      }
    ).cancelWebPrompt();

    expect(result).toEqual({ ok: true });
    expect(tui.abortActiveRunnable).toHaveBeenCalledWith("immediate");
    release?.();
  });

  it.each([
    ["glm-5", "glm-5"],
    ["happyhorse-1.0-r2v", ""],
  ])(
    "only switches providers when the requested model supports chat (%s)",
    async (requestedModel, expectedModel) => {
      const config = ConfigSchema.parse({
        provider: { default: "deepseek-openai" },
        providers: {
          "deepseek-openai": {
            type: "openai-compatible",
            apiKey: "test-key",
            disablePreheat: true,
            models: ["deepseek-flash"],
          },
          tokendance: {
            type: "openai-compatible",
            apiKey: "test-key",
            disablePreheat: true,
            models: ["deepseek-flash", "glm-5", "happyhorse-1.0-r2v"],
          },
        },
        models: {
          default: "deepseek-flash",
        },
      });
      const setModelOverride = vi.fn();
      const loop = {
        ...mockLoop,
        getConfig: () => config,
        getModelOverride: () => "deepseek-flash",
        setProvider: vi.fn(),
        setModelOverride,
      };
      const router = new CommandRouter(
        "/dummy/cwd",
        config,
        { ...mockProvider, id: "deepseek-openai" },
        vi.fn(),
        loop as any,
        mockTui as any,
        true,
        () => emptyCandidates(),
        vi.fn(),
        () => localState,
        vi.fn(),
        mockInteraction as any,
        false,
      );
      const updateSettings = (
        router as unknown as {
          updateWebUiSettings(patch: {
            provider?: string;
            model?: string;
          }): Promise<{ ok: boolean }>;
        }
      ).updateWebUiSettings.bind(router);

      const result = await updateSettings({ provider: "tokendance", model: requestedModel });
      if (!expectedModel) {
        expect(result.ok).toBe(false);
        expect(config.provider.default).toBe("deepseek-openai");
        expect(loop.setProvider).not.toHaveBeenCalled();
        expect(setModelOverride).not.toHaveBeenCalled();
        return;
      }
      expect(result).toEqual({ ok: true });
      expect(config.provider.default).toBe("tokendance");
      expect(setModelOverride).toHaveBeenCalledWith(expectedModel);
      expect(setModelOverride).toHaveBeenCalledTimes(1);
    },
  );

  it("commits provider and model together after the model prompt", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "provider-a" },
      providers: {
        "provider-a": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["model-a"],
        },
        "provider-b": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["model-b"],
        },
      },
      models: { default: "model-a" },
    });
    let activeModel = "model-a";
    const loop = {
      ...mockLoop,
      getConfig: () => config,
      getModelOverride: () => activeModel,
      setModelOverride: vi.fn((model: string) => {
        activeModel = model;
      }),
      clearModelOverride: vi.fn(),
      setProvider: vi.fn(),
    };
    const tui = { ...mockTui, syncFromLoop: vi.fn() };
    let resolveModel: ((value: string) => void) | undefined;
    const askSelect = vi
      .spyOn(Prompt, "askSelect")
      .mockResolvedValueOnce("provider-b")
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveModel = resolve;
          }),
      );
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "provider-a" },
      vi.fn(),
      loop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const refresh = vi
      .spyOn(router as any, "refreshProviderModels")
      .mockReturnValue(new Promise<boolean>(() => {}));

    const switching = router.route("/model");
    await vi.waitFor(() => expect(askSelect).toHaveBeenCalledTimes(2));
    expect(config.provider.default).toBe("provider-a");
    expect(loop.setProvider).not.toHaveBeenCalled();

    resolveModel?.("model-b");
    await expect(switching).resolves.toMatchObject({ processed: true });
    expect(config.provider.default).toBe("provider-b");
    expect(loop.setProvider).toHaveBeenCalledOnce();
    expect(loop.setModelOverride).toHaveBeenCalledWith("model-b");
    expect(tui.syncFromLoop).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(askSelect.mock.calls[0]?.[2]).toBeUndefined();
  });

  it("switches provider with automatic routing without an implicit refresh", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "provider-a" },
      providers: {
        "provider-a": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["model-a"],
        },
        "provider-b": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["model-b"],
        },
      },
      models: { default: "model-a" },
    });
    const loop = {
      ...mockLoop,
      getConfig: () => config,
      getModelOverride: () => "model-a",
      clearModelOverride: vi.fn(),
      setModelOverride: vi.fn(),
      setProvider: vi.fn(),
    };
    vi.spyOn(Prompt, "askSelect")
      .mockResolvedValueOnce("provider-b")
      .mockResolvedValueOnce("auto");
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "provider-a" },
      vi.fn(),
      loop as any,
      mockTui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const refresh = vi
      .spyOn(router as any, "refreshProviderModels")
      .mockReturnValue(new Promise<boolean>(() => {}));

    await expect(router.route("/model")).resolves.toMatchObject({
      processed: true,
    });

    expect(refresh).not.toHaveBeenCalled();
    expect(config.provider.default).toBe("provider-b");
    expect(loop.clearModelOverride).toHaveBeenCalledOnce();
    expect(config.models.default).toBe("model-b");
  });

  it("keeps the current provider when automatic routing has no target model", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "provider-a" },
      providers: {
        "provider-a": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["model-a"],
        },
        "provider-b": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: [],
        },
      },
      models: { default: "model-a" },
    });
    const clearModelOverride = vi.fn();
    const saveState = vi.fn();
    const loop = {
      ...mockLoop,
      getConfig: () => config,
      getModelOverride: () => "model-a",
      clearModelOverride,
      setModelOverride: vi.fn(),
      setProvider: vi.fn(),
    };
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "provider-a" },
      vi.fn(),
      loop as any,
      mockTui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );
    const switchProvider = (
      router as unknown as {
        switchProvider(
          providerId: string,
          model: string,
          options: { refreshCatalog: boolean },
        ): Promise<{ ok: boolean }>;
      }
    ).switchProvider.bind(router);

    await expect(
      switchProvider("provider-b", "__auto__", { refreshCatalog: false }),
    ).resolves.toMatchObject({ ok: false });

    expect(config.provider.default).toBe("provider-a");
    expect(config.models.default).toBe("model-a");
    expect(clearModelOverride).not.toHaveBeenCalled();
    expect(saveState).not.toHaveBeenCalled();
  });

  it("rolls back every provider surface when committing a switch fails", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "provider-a" },
      providers: {
        "provider-a": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["model-a"],
        },
        "provider-b": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["model-b"],
        },
      },
      models: { default: "model-a" },
    });
    const previousProvider = { ...mockProvider, id: "provider-a" };
    const setProviderInstance = vi.fn();
    const setProvider = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("Simulated loop provider failure");
      })
      .mockImplementationOnce(() => {});
    const setModelOverride = vi.fn();
    const loop = {
      ...mockLoop,
      getConfig: () => config,
      getModelOverride: () => "model-a",
      clearModelOverride: vi.fn(),
      setModelOverride,
      setProvider,
    };
    const router = new CommandRouter(
      process.cwd(),
      config,
      previousProvider,
      setProviderInstance,
      loop as any,
      mockTui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const switchProvider = (
      router as unknown as {
        switchProvider(
          providerId: string,
          model: string,
          options: { refreshCatalog: boolean },
        ): Promise<{ ok: boolean; message?: string }>;
      }
    ).switchProvider.bind(router);

    await expect(
      switchProvider("provider-b", "model-b", { refreshCatalog: false }),
    ).resolves.toMatchObject({
      ok: false,
      message: "Simulated loop provider failure",
    });

    expect(config.provider.default).toBe("provider-a");
    expect(setProvider).toHaveBeenCalledTimes(2);
    expect(setProvider).toHaveBeenLastCalledWith(previousProvider);
    expect(setProviderInstance).toHaveBeenLastCalledWith(previousProvider);
    expect(setModelOverride).toHaveBeenLastCalledWith("model-a");
  });

  it.each([
    [true, "Model catalog refreshed"],
    [false, "using the cached catalog"],
  ])(
    "refreshes the model catalog only when explicitly requested (success=%s)",
    async (refreshResult, expectedMessage) => {
      const config = ConfigSchema.parse({
        provider: { default: "provider-a" },
        providers: {
          "provider-a": {
            type: "openai-compatible",
            apiKey: "test-key",
            disablePreheat: true,
            models: ["model-a"],
          },
        },
        models: { default: "model-a" },
      });
      const askSelect = vi
        .spyOn(Prompt, "askSelect")
        .mockResolvedValueOnce("provider-a")
        .mockResolvedValueOnce("refresh")
        .mockResolvedValueOnce("cancel");
      const router = new CommandRouter(
        process.cwd(),
        config,
        { ...mockProvider, id: "provider-a" },
        vi.fn(),
        { ...mockLoop, getConfig: () => config } as any,
        mockTui as any,
        true,
        () => emptyCandidates(),
        vi.fn(),
        () => localState,
        vi.fn(),
        mockInteraction as any,
        false,
      );
      const refresh = vi
        .spyOn(router as any, "refreshProviderModels")
        .mockResolvedValue(refreshResult);

      await expect(router.route("/model")).resolves.toMatchObject({
        processed: true,
      });

      expect(refresh).toHaveBeenCalledOnce();
      expect(refresh).toHaveBeenCalledWith("provider-a", { timeoutMs: 5000 });
      expect(askSelect.mock.calls[1]?.[1]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: "refresh" }),
          expect.objectContaining({ value: "custom" }),
        ]),
      );
      expect(mockTui.addSystemMessage).toHaveBeenCalledWith(
        expect.stringContaining(expectedMessage),
        false,
      );
    },
  );

  it("updates the TUI immediately after a direct model command", async () => {
    const setModelOverride = vi.fn();
    const loop = {
      ...mockLoop,
      getConfig: () => ({ ...mockConfig, providers: {} }),
      setModelOverride,
    };
    const tui = { ...mockTui, syncFromLoop: vi.fn() };
    const router = new CommandRouter(
      process.cwd(),
      { ...mockConfig, providers: {} },
      mockProvider,
      vi.fn(),
      loop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );

    await router.route("/model model-next");

    expect(setModelOverride).toHaveBeenCalledWith("model-next");
    expect(tui.syncFromLoop).toHaveBeenCalledWith(loop);
  });

  it("unlocks automatic routing from the Web UI model selector", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["deepseek-flash", "deepseek-v4-pro"],
        },
      },
      models: { default: "deepseek-flash" },
    });
    const clearModelOverride = vi.fn();
    const loop = {
      ...mockLoop,
      getConfig: () => config,
      clearModelOverride,
      setModelOverride: vi.fn(),
    };
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "deepseek-openai" },
      vi.fn(),
      loop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const updateSettings = (
      router as unknown as {
        updateWebUiSettings(patch: {
          model?: string;
        }): Promise<{ ok: boolean }>;
      }
    ).updateWebUiSettings.bind(router);

    await expect(updateSettings({ model: "__auto__" })).resolves.toEqual({
      ok: true,
    });
    expect(clearModelOverride).toHaveBeenCalledOnce();
    expect(loop.setModelOverride).not.toHaveBeenCalled();
  });

  it("applies a combined same-provider model update from the Web UI", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["deepseek-flash", "deepseek-v4-pro"],
        },
      },
      models: { default: "deepseek-flash" },
    });
    const setModelOverride = vi.fn();
    const saveState = vi.fn();
    const loop = {
      ...mockLoop,
      getConfig: () => config,
      setModelOverride,
    };
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "deepseek-openai" },
      vi.fn(),
      loop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );
    const updateSettings = (
      router as unknown as {
        updateWebUiSettings(patch: {
          provider: string;
          model: string;
        }): Promise<{ ok: boolean }>;
      }
    ).updateWebUiSettings.bind(router);

    await expect(
      updateSettings({
        provider: "deepseek-openai",
        model: "deepseek-v4-pro",
      }),
    ).resolves.toEqual({ ok: true });

    expect(setModelOverride).toHaveBeenCalledWith("deepseek-v4-pro");
    expect(saveState).toHaveBeenCalledWith({
      lastProvider: "deepseek-openai",
      lastModel: "deepseek-v4-pro",
    });
  });

  it("does not partially apply language when a combined provider update is invalid", async () => {
    const config = ConfigSchema.parse({
      language: "en",
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["deepseek-flash"],
        },
      },
      models: { default: "deepseek-flash" },
    });
    const saveState = vi.fn();
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "deepseek-openai" },
      vi.fn(),
      { ...mockLoop, getConfig: () => config } as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );
    const updateSettings = (
      router as unknown as {
        updateWebUiSettings(patch: {
          language: "zh";
          provider: string;
        }): Promise<{ ok: boolean }>;
      }
    ).updateWebUiSettings.bind(router);

    await expect(
      updateSettings({ language: "zh", provider: "missing-provider" }),
    ).resolves.toMatchObject({ ok: false });

    expect(config.language).toBe("en");
    expect(saveState).not.toHaveBeenCalledWith({ language: "zh" });
  });

  it("rejects Web UI settings while a terminal run owns the runtime", async () => {
    const config = ConfigSchema.parse({
      language: "en",
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["deepseek-flash"],
        },
      },
      models: { default: "deepseek-flash" },
    });
    const setModelOverride = vi.fn();
    const saveState = vi.fn();
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "deepseek-openai" },
      vi.fn(),
      {
        ...mockLoop,
        getConfig: () => config,
        setModelOverride,
      } as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );
    const releaseRun = router.beginTerminalRun();
    expect(releaseRun).toBeTypeOf("function");
    const updateSettings = (
      router as unknown as {
        updateWebUiSettings(patch: {
          language: "zh";
          model: string;
        }): Promise<{ ok: boolean; message?: string }>;
      }
    ).updateWebUiSettings.bind(router);

    await expect(
      updateSettings({ language: "zh", model: "deepseek-flash" }),
    ).resolves.toEqual({
      ok: false,
      message: "Wait for the active task to finish before changing settings.",
    });

    expect(config.language).toBe("en");
    expect(setModelOverride).not.toHaveBeenCalled();
    expect(saveState).not.toHaveBeenCalled();
    releaseRun?.();
  });

  it("rejects a Web UI model override outside the active provider catalog", async () => {
    const config = ConfigSchema.parse({
      provider: { default: "deepseek" },
      providers: {
        deepseek: {
          type: "openai-compatible",
          baseUrl: "https://api.deepseek.com",
          apiKey: "test-key",
          disablePreheat: true,
          models: ["deepseek-flash", "deepseek-v4-pro"],
        },
      },
      models: { default: "deepseek-flash" },
    });
    const setModelOverride = vi.fn();
    const loop = {
      ...mockLoop,
      getConfig: () => config,
      getModelOverride: () => "DeepSeek-V4.1-Flash",
      setModelOverride,
    };
    const router = new CommandRouter(
      process.cwd(),
      config,
      { ...mockProvider, id: "deepseek" },
      vi.fn(),
      loop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const updateSettings = (
      router as unknown as {
        updateWebUiSettings(patch: {
          model: string;
        }): Promise<{ ok: boolean; message?: string }>;
      }
    ).updateWebUiSettings.bind(router);

    await expect(
      updateSettings({ model: "DeepSeek-V4.1-Flash" }),
    ).resolves.toEqual({
      ok: false,
      message: "Model is not available for provider deepseek: DeepSeek-V4.1-Flash",
    });
    expect(setModelOverride).not.toHaveBeenCalled();
  });

  it("rejects Web UI settings that weaken managed policy", async () => {
    const config = ConfigSchema.parse({
      permissions: { mode: "strict" },
      tools: { webSearch: { enabled: false } },
      managedPolicy: {
        allowedModels: ["deepseek-v4-pro"],
        minimumPermissionMode: "strict",
        disableWebSearch: true,
        maxIterations: 200,
      },
    });
    const loop = { ...mockLoop, getConfig: () => config };
    const router = new CommandRouter(
      process.cwd(),
      config,
      mockProvider,
      vi.fn(),
      loop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );
    const updateSettings = (
      router as unknown as {
        updateWebUiSettings(patch: {
          model?: string;
          permissionMode?: "auto";
          webSearchEnabled?: boolean;
          agentMaxIterations?: number;
        }): Promise<{ ok: boolean; message?: string }>;
      }
    ).updateWebUiSettings.bind(router);

    await expect(
      updateSettings({ permissionMode: "auto" }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("strict"),
    });
    await expect(
      updateSettings({ model: "unapproved-model" }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("model"),
    });
    await expect(
      updateSettings({ webSearchEnabled: true }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("web search"),
    });
    await expect(
      updateSettings({ agentMaxIterations: 500 }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("iterations"),
    });
    expect(config.permissions.mode).toBe("strict");
    expect(config.tools.webSearch.enabled).toBe(false);
  });

  it("applies and remembers unrestricted Full Access from the Web UI", async () => {
    const config = ConfigSchema.parse({});
    const saveState = vi.fn();
    const tui = { ...mockTui, setPermissionsMode: vi.fn() };
    const router = new CommandRouter(
      process.cwd(),
      config,
      mockProvider,
      vi.fn(),
      { ...mockLoop, getConfig: () => config } as any,
      tui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );
    const updateSettings = (
      router as unknown as {
        updateWebUiSettings(patch: {
          permissionMode: "auto";
        }): Promise<{ ok: boolean; message?: string }>;
      }
    ).updateWebUiSettings.bind(router);

    await expect(updateSettings({ permissionMode: "auto" })).resolves.toEqual({
      ok: true,
    });
    expect(config.permissions).toMatchObject({
      mode: "auto",
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
      blockDangerousCommands: false,
      protectSecrets: false,
    });
    expect(tui.setPermissionsMode).toHaveBeenCalledWith("auto");
    expect(saveState).toHaveBeenCalledWith({ permissionMode: "auto" });
  });

  it("applies and remembers the Web UI long-task iteration limit", async () => {
    const config = ConfigSchema.parse({});
    const saveState = vi.fn();
    const router = new CommandRouter(
      process.cwd(),
      config,
      mockProvider,
      vi.fn(),
      { ...mockLoop, getConfig: () => config } as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );
    const updateSettings = (
      router as unknown as {
        updateWebUiSettings(patch: {
          agentMaxIterations: number;
        }): Promise<{ ok: boolean; message?: string }>;
      }
    ).updateWebUiSettings.bind(router);

    await expect(updateSettings({ agentMaxIterations: 500 })).resolves.toEqual({
      ok: true,
    });
    expect(config.agent.maxIterations).toBe(500);
    expect(saveState).toHaveBeenCalledWith({ agentMaxIterations: 500 });
  });

  it("applies a validated Agent Profile to subsequent Web UI turns", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-profile-"));
    try {
      const profiles = join(cwd, ".agents", "agents");
      mkdirSync(profiles, { recursive: true });
      writeFileSync(
        join(profiles, "reviewer.yaml"),
        [
          "name: reviewer",
          "description: Evidence-first reviewer",
          "allowedTools: [read_file, git_diff]",
          "skills: [review-workflow]",
          "memory: none",
          "maxTurns: 80",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(profiles, "isolated.yaml"),
        ["name: isolated", "isolation: worktree", ""].join("\n"),
      );
      const config = ConfigSchema.parse({});
      const saveState = vi.fn();
      const setAgentProfile = vi.fn();
      const loop = {
        ...mockLoop,
        getConfig: () => config,
        setAgentProfile,
      };
      const router = new CommandRouter(
        cwd,
        config,
        { ...mockProvider, id: config.provider.default },
        vi.fn(),
        loop as any,
        mockTui as any,
        false,
        () => emptyCandidates(),
        vi.fn(),
        () => localState,
        saveState,
        mockInteraction as any,
        false,
      );
      const updateSettings = (
        router as unknown as {
          updateWebUiSettings(patch: {
            agentProfile: string;
          }): Promise<{ ok: boolean; message?: string }>;
        }
      ).updateWebUiSettings.bind(router);

      await expect(
        updateSettings({ agentProfile: "reviewer" }),
      ).resolves.toEqual({ ok: true });
      expect(config.agents.defaultProfile).toBe("reviewer");
      expect(config.agent.maxIterations).toBe(80);
      expect(setAgentProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "reviewer",
          allowedTools: ["read_file", "git_diff"],
          skills: ["review-workflow"],
          memory: "none",
        }),
      );
      expect(saveState).toHaveBeenCalledWith({
        agentProfile: "reviewer",
        agentMaxIterations: 80,
      });
      await expect(
        updateSettings({ agentProfile: "isolated" }),
      ).resolves.toMatchObject({
        ok: false,
        message: expect.stringContaining("worktree isolation"),
      });
      await expect(router.route("/agent default")).resolves.toMatchObject({
        processed: true,
      });
      expect(config.agents.defaultProfile).toBeUndefined();
      expect(setAgentProfile).toHaveBeenLastCalledWith(undefined);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("applies and remembers unrestricted Full Access from /mode", async () => {
    const config = ConfigSchema.parse({});
    const saveState = vi.fn();
    const loop = { ...mockLoop, getConfig: () => config };
    const router = new CommandRouter(
      process.cwd(),
      config,
      mockProvider,
      vi.fn(),
      loop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      saveState,
      mockInteraction as any,
      false,
    );

    await expect(router.route("/mode auto")).resolves.toMatchObject({
      processed: true,
    });
    expect(config.permissions).toMatchObject({
      mode: "auto",
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
      blockDangerousCommands: false,
      protectSecrets: false,
    });
    expect(saveState).toHaveBeenCalledWith({ permissionMode: "auto" });
    expect(mockTui.syncFromLoop).toHaveBeenCalledWith(loop);
  });

  it("accepts /permissions as the mode compatibility alias", async () => {
    const config = ConfigSchema.parse({});
    const loop = { ...mockLoop, getConfig: () => config };
    const router = new CommandRouter(
      process.cwd(),
      config,
      mockProvider,
      vi.fn(),
      loop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );

    await expect(router.route("/permissions strict")).resolves.toMatchObject({
      processed: true,
    });
    expect(config.permissions.mode).toBe("strict");
  });

  it("commits explicit messages in Full Access and requires a complete generated message for /commit", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-full-access-commit-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd });
      execFileSync("git", ["config", "user.email", "cobun@example.invalid"], {
        cwd,
      });
      execFileSync("git", ["config", "user.name", "CoBun Test"], { cwd });
      execFileSync("git", ["config", "commit.gpgSign", "false"], { cwd });
      execFileSync("git", ["config", "core.hooksPath", ".git/no-hooks"], {
        cwd,
      });
      writeFileSync(join(cwd, "change.txt"), "ready\n", "utf8");

      const config = ConfigSchema.parse({});
      expect(applyPermissionModePreset(config, "auto")).toEqual({ ok: true });
      const askApproval = vi
        .spyOn(Prompt, "askApproval")
        .mockRejectedValue(new Error("Full Access must not prompt."));
      const router = new CommandRouter(
        cwd,
        config,
        mockProvider,
        vi.fn(),
        { ...mockLoop, getConfig: () => config } as any,
        mockTui as any,
        false,
        () => emptyCandidates(),
        vi.fn(),
        () => localState,
        vi.fn(),
        mockInteraction as any,
        false,
      );

      await expect(router.route("/commit test: full access")).resolves.toEqual({
        shouldExit: false,
        processed: true,
      });
      expect(askApproval).not.toHaveBeenCalled();
      expect(
        execFileSync("git", ["show", "-s", "--format=%s", "HEAD"], {
          cwd,
          encoding: "utf8",
        }).trim(),
      ).toBe("test: full access");
      const head = () =>
        execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
      const before = head();
      writeFileSync(join(cwd, "change.txt"), "second change\n", "utf8");
      execFileSync("git", ["add", "change.txt"], { cwd });
      mockProvider.chat.mockImplementationOnce(async function*() {
        yield { type: "text_delta", text: "fix: interrupted subject" };
      });
      await router.route("/commit");
      expect(head()).toBe(before);
      mockProvider.chat.mockImplementationOnce(async function*() {
        yield { type: "text_delta", text: "fix: complete subject" };
        yield { type: "done" };
      });
      await router.route("/commit");
      expect(
        execFileSync("git", ["show", "-s", "--format=%s", "HEAD"], { cwd, encoding: "utf8" })
          .trim(),
      ).toBe("fix: complete subject");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("should output help message when /help is executed", async () => {
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      mockLoop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );

    const result = await router.route("/help");
    expect(result.processed).toBe(true);
    expect(result.shouldExit).toBe(false);
    // useFullscreenTui=false → printOutput → console.log (TUI not active)
    expect(result.processed).toBe(true);
  });

  it("should return processed: false for non-slash command inputs", async () => {
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      mockLoop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );

    const result = await router.route("create a login page");
    expect(result.processed).toBe(false);
    expect(result.shouldExit).toBe(false);
    expect(result.input).toBe("create a login page");
  });

  it("returns expanded custom-command text to the agent caller", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-command-router-"));
    try {
      mkdirSync(join(cwd, ".cobun", "commands"), { recursive: true });
      writeFileSync(
        join(cwd, ".cobun", "commands", "math-draft.md"),
        "Use $cumcm-draft to process $ARGUMENTS.",
        "utf8",
      );
      const router = new CommandRouter(
        cwd,
        mockConfig,
        mockProvider,
        vi.fn(),
        mockLoop as any,
        mockTui as any,
        false,
        () => emptyCandidates(),
        vi.fn(),
        () => localState,
        vi.fn(),
        mockInteraction as any,
        false,
      );

      await expect(router.route("/math-draft paper/main.tex")).resolves.toEqual(
        {
          shouldExit: false,
          processed: false,
          input: "Use $cumcm-draft to process paper/main.tex.",
        },
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it.each(["missing", "disabled", "global-off", "quote"])(
    "blocks a %s workflow before terminal or WebUI agent execution",
    async (problem) => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-router-preflight-"));
      try {
        mkdirSync(join(cwd, ".cobun", "commands"), { recursive: true });
        mkdirSync(join(cwd, ".agents", "skills", "review"), {
          recursive: true,
        });
        writeFileSync(
          join(cwd, ".agents", "skills", "review", "SKILL.md"),
          "---\nname: review\ndescription: Review code.\n---\nInspect safely.",
        );
        writeFileSync(
          join(cwd, ".cobun", "commands", "preflight.md"),
          `---\nskills: [${problem === "missing" ? "missing" : "review"}]\n---\nReview $1.`,
        );
        const config = ConfigSchema.parse({
          skills: {
            directories: [".agents/skills"],
            enabled: problem !== "global-off",
            disabled: problem === "disabled" ? ["review"] : [],
          },
        });
        const run = vi.fn();
        const prepareUserTurn = vi.fn();
        const addSystemMessage = vi.fn();
        type RouterArgs = ConstructorParameters<typeof CommandRouter>;
        const router = new CommandRouter(
          cwd,
          config,
          mockProvider as unknown as RouterArgs[2],
          vi.fn(),
          { ...mockLoop, run, prepareUserTurn } as unknown as RouterArgs[4],
          { ...mockTui, addSystemMessage } as unknown as RouterArgs[5],
          true,
          () => ({
            commands: [],
            commandDetails: [],
            files: [],
            symbols: [],
            sessions: [],
          }),
          vi.fn(),
          () => localState,
          vi.fn(),
          mockInteraction as unknown as RouterArgs[11],
        );
        const prompt = problem === "quote" ? '/preflight "unfinished' : "/preflight target";
        const result = await router.route(prompt);
        expect(result).toMatchObject({
          processed: true,
          shouldExit: false,
          error: expect.any(String),
        });
        expect(result.input).toBeUndefined();
        expect(addSystemMessage).toHaveBeenCalledWith(
          expect.stringContaining("/preflight:"),
          false,
        );
        const web = router as unknown as {
          submitWebPrompt(
            prompt: string,
          ): Promise<{ ok: boolean; message?: string }>;
        };
        await expect(web.submitWebPrompt(prompt)).resolves.toEqual({
          ok: false,
          message: result.error,
        });
        expect(run).not.toHaveBeenCalled();
        expect(prepareUserTurn).not.toHaveBeenCalled();
        expect(router.isWebUiBusy()).toBe(false);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );

  it("should output error message for unknown command", async () => {
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      mockLoop as any,
      mockTui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );

    const result = await router.route("/invalidcommand");
    expect(result.processed).toBe(true);
    expect(result.shouldExit).toBe(false);
    const web = await router["submitWebPrompt"]("/invalidcommand");
    expect(web).toMatchObject({ ok: false, message: expect.stringContaining("Unknown command") });
  });

  it("routes command output through fullscreen TUI when active", async () => {
    const addSystemMessage = vi.fn();
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
    const tui = {
      ...mockTui,
      isActive: true,
      addSystemMessage,
    };
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      mockLoop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );

    const result = await router.route("/exit");

    expect(result).toEqual({ shouldExit: true, processed: true });
    expect(addSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining("Exiting"),
      false,
    );
    expect(consoleLog).not.toHaveBeenCalled();
  });

  it("keeps the /chat picker open after deleting a session", async () => {
    let sessions = [
      {
        id: "session-1",
        title: "First",
        createdAt: "2026-06-28T01:00:00.000Z",
        model: "deepseek-flash",
      },
      {
        id: "session-2",
        title: "Second",
        createdAt: "2026-06-28T02:00:00.000Z",
        model: "deepseek-flash",
      },
    ];
    const deleteSession = vi.fn((id: string) => {
      sessions = sessions.filter((session) => session.id !== id);
    });
    const askSelectWithDelete = vi
      .spyOn(Prompt, "askSelectWithDelete")
      .mockResolvedValueOnce({ action: "delete", value: "session-1" })
      .mockResolvedValueOnce({ action: "delete", value: "session-2" });
    vi.spyOn(console, "log").mockImplementation(() => {});

    const loop = {
      ...mockLoop,
      state: { sessionId: "active-session" },
      sessionManager: {
        getActiveSession: () => ({ id: "active-session" }),
      },
      getSessions: vi.fn(() => sessions),
      getSessionId: vi.fn(() => "active-session"),
      deleteSession,
      startNewSession: vi.fn(),
      resumeSession: vi.fn(),
    };
    const tui = {
      ...mockTui,
      isActive: false,
      loadHistory: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      loop as any,
      tui as any,
      false,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );

    const result = await router.route("/chat");

    expect(result).toEqual({ shouldExit: false, processed: true });
    expect(deleteSession).toHaveBeenCalledTimes(2);
    expect(deleteSession).toHaveBeenNthCalledWith(1, "session-1");
    expect(deleteSession).toHaveBeenNthCalledWith(2, "session-2");
    expect(askSelectWithDelete).toHaveBeenCalledTimes(2);
    expect(askSelectWithDelete.mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: "session-1" }),
        expect.objectContaining({ value: "session-2" }),
      ]),
    );
    expect(askSelectWithDelete.mock.calls[1][1]).toEqual(
      expect.arrayContaining([expect.objectContaining({ value: "session-2" })]),
    );
    expect(askSelectWithDelete.mock.calls[1][1]).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ value: "session-1" })]),
    );
    expect(askSelectWithDelete.mock.calls[1][2]).toEqual(
      expect.objectContaining({ initialSelectedValue: "session-2" }),
    );
  });

  it("silently reloads history after deleting the active session in fullscreen", async () => {
    let sessions = [
      {
        id: "session-1",
        title: "First",
        createdAt: "2026-06-28T01:00:00.000Z",
        model: "deepseek-flash",
      },
      {
        id: "session-2",
        title: "Second",
        createdAt: "2026-06-28T02:00:00.000Z",
        model: "deepseek-flash",
      },
    ];
    const reloadedHistory = [
      {
        role: "user",
        content: [{ type: "text", text: "still here" }],
      },
    ];
    const deleteSession = vi.fn((id: string) => {
      sessions = sessions.filter((session) => session.id !== id);
    });
    const askSelectWithDelete = vi
      .spyOn(Prompt, "askSelectWithDelete")
      .mockResolvedValueOnce({ action: "delete", value: "session-1" })
      .mockResolvedValueOnce({ action: "cancel" });
    const sessionState = { sessionId: "session-1" };
    const loop = {
      ...mockLoop,
      state: sessionState,
      sessionManager: {
        getActiveSession: () => ({ id: "session-1" }),
      },
      getSessions: vi.fn(() => sessions),
      getSessionId: vi.fn(() => sessionState.sessionId),
      getHistory: vi.fn(() => reloadedHistory),
      deleteSession,
      startNewSession: vi.fn(),
      resumeSession: vi.fn((id: string) => {
        sessionState.sessionId = id;
        return true;
      }),
    };
    const tui = {
      ...mockTui,
      isActive: true,
      loadHistory: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    const router = new CommandRouter(
      "/dummy/cwd",
      mockConfig,
      mockProvider,
      vi.fn(),
      loop as any,
      tui as any,
      true,
      () => emptyCandidates(),
      vi.fn(),
      () => localState,
      vi.fn(),
      mockInteraction as any,
      false,
    );

    const result = await router.route("/chat");

    expect(result).toEqual({ shouldExit: false, processed: true });
    expect(deleteSession).toHaveBeenCalledWith("session-1");
    expect(loop.resumeSession).toHaveBeenCalledWith("session-2");
    expect(tui.loadHistory).toHaveBeenCalledWith(reloadedHistory, {
      silent: true,
    });
    expect(askSelectWithDelete.mock.calls[0][2]).toEqual(
      expect.objectContaining({ suppressCloseRenderOnDelete: true }),
    );
  });

  it("handles /fork, /diff, /export, WebUI fork, and @file auto-context binding", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-router-features-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd });
      execFileSync("git", ["config", "user.email", "test@cobun.dev"], { cwd });
      execFileSync("git", ["config", "user.name", "CoBun Test"], { cwd });
      mkdirSync(join(cwd, "src"), { recursive: true });
      writeFileSync(join(cwd, "src", "app.ts"), "export const v = 1;\n", "utf8");
      execFileSync("git", ["add", "."], { cwd });
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd });
      writeFileSync(join(cwd, "src", "app.ts"), "export const v = 2;\n", "utf8");

      const addReadOnlyFilePublic = vi.fn();
      const forkSession = vi.fn((title?: string) => ({
        id: "forked-session-1",
        title: title || "Forked Chat",
      }));
      const loop = {
        ...mockLoop,
        getSessionId: () => "base-session-1",
        getSessions: () => [
          {
            id: "base-session-1",
            title: "Base Chat",
            createdAt: "2026-12-07T00:00:00.000Z",
          },
        ],
        getHistory: () => [
          {
            id: "u1",
            role: "user" as const,
            createdAt: "2026-12-07T00:00:00.000Z",
            content: [{ type: "text" as const, text: "Check @src/app.ts please" }],
          },
        ],
        addReadOnlyFilePublic,
        forkSession,
        run: vi.fn(async (): Promise<AgentLoopRunOutcome> => ({
          status: "completed",
          sessionId: "base-session-1",
          attempts: 1,
        })),
        prepareUserTurn: vi.fn(),
        state: { sessionId: "base-session-1" },
      };
      const tui = {
        ...mockTui,
        isActive: true,
        start: vi.fn(),
        stop: vi.fn(),
        loadHistory: vi.fn(),
        addSystemMessage: vi.fn(),
        setActiveRunnable: vi.fn(),
        finishAttempt: vi.fn(),
      };
      const interaction = {
        askApproval: vi.fn(),
        showText: vi.fn(),
        showDiff: vi.fn(),
      };
      const router = new CommandRouter(
        cwd,
        mockConfig,
        mockProvider,
        vi.fn(),
        loop as any,
        tui as any,
        true,
        () => ({ ...emptyCandidates(), files: ["src/app.ts"] }),
        vi.fn(),
        () => localState,
        vi.fn(),
        interaction as any,
        false,
      );

      await expect(router.route("/fork Feature branch")).resolves.toEqual({
        shouldExit: false,
        processed: true,
      });
      expect(forkSession).toHaveBeenCalledWith("Feature branch");

      const webFork = await (
        router as unknown as {
          updateWebUiSession(action: { action: "fork"; sessionId?: string }): Promise<{
            ok: boolean;
            message?: string;
          }>;
        }
      ).updateWebUiSession({ action: "fork" });
      expect(webFork.ok).toBe(true);
      expect(forkSession).toHaveBeenCalledTimes(2);

      await expect(router.route("/diff")).resolves.toEqual({
        shouldExit: false,
        processed: true,
      });
      expect(tui.stop).toHaveBeenCalled();
      expect(tui.start).toHaveBeenCalled();

      await expect(router.route("/export markdown")).resolves.toEqual({
        shouldExit: false,
        processed: true,
      });
      expect(tui.addSystemMessage).toHaveBeenCalledWith(
        expect.stringContaining(".cobun/exports/"),
        false,
      );

      const promptResult = await router.route("Inspect @src/app.ts now");
      expect(promptResult.processed).toBe(false);
      expect(addReadOnlyFilePublic).toHaveBeenCalledWith(
        "src/app.ts",
        "Mentioned with @file",
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
