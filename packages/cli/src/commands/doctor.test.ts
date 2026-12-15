import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import {
  buildDoctorReport,
  buildDoctorSnapshot,
  DoctorSnapshotSchema,
  runDoctor,
} from "./doctor.js";
import {
  ConfigLoader,
  ConfigSchema,
  DEFAULT_CONFIG,
  applyPermissionModePreset,
} from "@cobun-oven/config";
import { DEEPSEEK_FLASH_VERSION } from "@cobun-oven/model-providers";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("doctor diagnostics", () => {
  it("applies an explicit provider override before probing or reporting", async () => {
    const loadConfig = vi
      .spyOn(ConfigLoader, "loadSync")
      .mockReturnValue(ConfigSchema.parse(DEFAULT_CONFIG));
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    await runDoctor("D:/repo", { provider: "tokendance", json: true });

    expect(loadConfig).toHaveBeenCalledWith("D:/repo", {
      provider: { default: "tokendance" },
    });
  });

  it("summarizes capabilities without exposing secret values", () => {
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      provider: { default: "deepseek-openai" },
      models: {
        default: "deepseek-flash",
        fast: "deepseek-flash",
        planner: "deepseek-v4-pro",
        coder: "deepseek-v4-pro",
        reviewer: "deepseek-v4-pro",
        summarizer: "deepseek-flash",
        embedding: "text-embedding-3-small",
      },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          baseUrl: "https://api.deepseek.com",
          apiKeyEnv: "DEEPSEEK_API_KEY",
          apiKey: "secret-deepseek-key",
        },
      },
      security: {
        trustProjectExecutables: false,
      },
      permissions: {
        mode: "normal",
        allowRead: true,
        requireApprovalForWrite: true,
        requireApprovalForBash: true,
        blockDangerousCommands: true,
        protectSecrets: true,
        protectedPaths: [],
      },
      context: {
        maxFilesToIndex: 5000,
        maxFileSizeKb: 512,
        ignore: [],
        autoCompact: true,
        compactThreshold: 0.75,
        autoRepair: false,
        testCommands: [],
      },
      agent: {
        maxIterations: 8,
        fastMaxOutputTokens: 8192,
        maxOutputTokens: 16384,
        teamPreset: "balanced",
        maxReviewAttempts: 3,
        maxReviewConcurrency: 2,
      },
      tools: {
        bash: { enabled: true, timeoutMs: 120000 },
        webSearch: {
          enabled: true,
          provider: "auto",
          searxngUrls: ["http://localhost:8080"],
          tavilyApiKeyEnv: "TAVILY_API_KEY",
          tavilyBaseUrl: "https://api.tavily.com/search",
          timeoutMs: 8000,
          maxResults: 8,
        },
        mcp: { enabled: false },
      },
      skills: {
        enabled: true,
        directories: [".cobun/skills", ".agents/skills"],
        activation: "auto",
        maxActive: 3,
        disabled: [],
        maxSkillBytes: 24000,
        maxAutoSkillBytes: 8000,
      },
      mcpServers: {},
      hooks: {},
      pricing: {},
      budgetLimit: 10,
      session: { store: "sqlite", path: ".cobun/sessions.sqlite" },
      autocomplete: {
        enabled: true,
        provider: "ollama",
        model: "qwen2.5-coder:1.5b",
        debounceMs: 150,
      },
      tui: { mouse: true, scrollSpeed: 50 },
      editor: "notepad.exe",
      autoCommit: false,
      language: "en",
      name: "cobun-project",
    });

    const report = buildDoctorReport("D:/repo", config, {
      exec: (command) => {
        if (command === "git --version") return "git version 2.50.0";
        if (command === "rg --version") return "ripgrep 14.1.1\nfeatures";
        if (command === "git status --short") return "";
        return "";
      },
      env: {
        TAVILY_API_KEY: "secret-tavily-key",
      },
      deepseek: true,
    });

    expect(report).toContain("CoBun Diagnostics");
    expect(report).toContain("DeepSeek V4 automatic-cache profile is active");
    expect(report).toContain("review attempts=3 · concurrency=2");
    expect(report).toContain("DeepSeek Official Alignment");
    expect(report).toContain("No retired DeepSeek model names");
    expect(report).toContain("DeepSeek V4 model roles");
    expect(report).toContain("Provider benchmark");
    expect(report).toContain("Realtime lookup enabled");
    expect(report).toContain("Skills:");
    expect(report).toContain("API key loaded from DEEPSEEK_API_KEY");
    expect(report).not.toContain("secret-deepseek-key");
    expect(report).not.toContain("secret-tavily-key");
  });

  it("gives an actionable failure when the provider key is missing", () => {
    const config = ConfigSchema.parse({
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          baseUrl: "https://api.deepseek.com",
          apiKeyEnv: "DEEPSEEK_API_KEY",
        },
      },
    });

    const report = buildDoctorReport("D:/repo", config, {
      exec: () => "",
      env: {},
    });

    expect(report).toContain("API key not found in DEEPSEEK_API_KEY");
    expect(report).toContain("run `cobun login`");
    expect(report).not.toContain("API key loaded from DEEPSEEK_API_KEY");
  });

  it("builds a versioned, path-redacted machine-readable support snapshot", () => {
    const config = ConfigSchema.parse({
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          baseUrl: "https://private-user:private-password@api.deepseek.com?api_key=private-query",
          apiKeyEnv: "DEEPSEEK_API_KEY",
          apiKey: "private-provider-secret",
        },
      },
    });

    const snapshot = buildDoctorSnapshot(
      "D:/Customers/PrivateProject",
      config,
      {
        exec: (command) => {
          if (command === "git --version") return "git version 2.50.0";
          if (command === "rg --version") return "ripgrep 14.1.1\nfeatures";
          if (command === "git status --short") return " M src/index.ts";
          return "";
        },
        env: {},
        providerProbeText: "Bearer private-probe-token",
        providerProbeOk: false,
      },
    );

    expect(DoctorSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.workspace).toEqual({
      name: "PrivateProject",
      pathRedacted: true,
    });
    expect(snapshot.runtime.gitDirty).toBe(true);
    expect(snapshot.status).toBe("error");
    expect(snapshot.provider.deepSeekApiFormat).toBe("chat-completions");
    expect(snapshot.provider.deepSeekFlashVersion).toBe(DEEPSEEK_FLASH_VERSION);
    expect(snapshot.issues.map((issue) => issue.code)).toContain(
      "provider.probe.failed",
    );
    expect(JSON.stringify(snapshot)).not.toMatch(
      /Customers|private-user|private-password|private-query|private-provider-secret|private-probe-token/,
    );
  });

  it("keeps inherited DeepSeek roles out of OAuth endpoint diagnostics", () => {
    const config = ConfigSchema.parse({
      provider: { default: "oauth-openrouter" },
      providers: {
        "oauth-openrouter": {
          type: "openai-compatible",
          oauth: "openrouter",
          baseUrl: "https://openrouter.ai/api/v1",
          models: ["meta/example:free"],
        },
      },
    });
    const snapshot = buildDoctorSnapshot(process.cwd(), config, { exec: () => "1.0", env: {} });
    expect(snapshot.provider.deepSeekProfile).toBe(false);
    expect(snapshot.issues.filter(issue => issue.code.startsWith("provider.deepseek."))).toEqual(
      [],
    );
  });

  it("accepts an explicitly declared DeepSeek-compatible gateway", () => {
    const config = ConfigSchema.parse({
      provider: { default: "gateway" },
      providers: {
        gateway: {
          type: "openai-compatible",
          baseUrl: "https://gateway.example/v1",
          apiKey: "private-gateway-key",
          deepSeekApiFormat: "chat-completions",
          models: ["deepseek-flash", "deepseek-v4-pro"],
        },
      },
    });

    const snapshot = buildDoctorSnapshot("D:/repo", config, {
      exec: (command) => {
        if (command === "git --version") return "git version 2.50.0";
        if (command === "rg --version") return "ripgrep 14.1.1\nfeatures";
        if (command === "git status --short") return "";
        return "";
      },
      env: {},
    });

    expect(snapshot.status).toBe("ok");
    expect(snapshot.provider.deepSeekProfile).toBe(true);
    expect(snapshot.provider.type).toBe("openai-compatible");
    expect(snapshot.issues).not.toContainEqual(
      expect.objectContaining({
        code: "provider.deepseek.endpoint_nonofficial",
      }),
    );
  });

  it("reports the effective DeepSeek provider for a legacy official profile", () => {
    const config = structuredClone(DEFAULT_CONFIG);
    config.providers.deepseek.type = "openai-compatible";

    const snapshot = buildDoctorSnapshot("D:/repo", config, {
      exec: () => "",
      env: {},
    });

    expect(snapshot.provider.type).toBe("deepseek");
  });

  it("reports host boundaries and process sandboxing as disabled in Full Access", () => {
    const config = ConfigSchema.parse({});
    applyPermissionModePreset(config, "auto");

    const snapshot = buildDoctorSnapshot("D:/repo", config, {
      exec: () => "",
      env: {},
    });
    const report = buildDoctorReport("D:/repo", config, {
      exec: () => "",
      env: {},
    });

    expect(snapshot.capabilityBoundaries).toMatchObject({
      workspaceBoundary: false,
      osSandbox: false,
      networkIsolation: false,
      sandboxMode: "off",
      sandboxReason: expect.stringContaining("Full Access"),
    });
    expect(report).toContain("disabled by Full Access");
  });

  it("fails diagnostics when required process isolation is unavailable", () => {
    const config = ConfigSchema.parse({
      tools: { bash: { sandbox: "required" } },
    });

    const snapshot = buildDoctorSnapshot("D:/repo", config, {
      exec: () => "",
      env: {},
      sandboxPlatform: "freebsd",
    });

    expect(snapshot.status).toBe("error");
    expect(snapshot.issues).toContainEqual(
      expect.objectContaining({ code: "sandbox.required_unavailable" }),
    );
  });

  it("warns when a compatible DeepSeek gateway has no declared API format", () => {
    const config = ConfigSchema.parse({
      provider: { default: "gateway" },
      providers: {
        gateway: {
          type: "openai-compatible",
          baseUrl: "https://gateway.example/v1",
          apiKey: "private-gateway-key",
          models: ["deepseek-flash", "deepseek-v4-pro"],
        },
      },
    });

    const snapshot = buildDoctorSnapshot("D:/repo", config, {
      exec: (command) => {
        if (command === "git --version") return "git version 2.50.0";
        if (command === "rg --version") return "ripgrep 14.1.1\nfeatures";
        if (command === "git status --short") return "";
        return "";
      },
      env: {},
    });

    expect(snapshot.status).toBe("warning");
    expect(snapshot.issues).toContainEqual(
      expect.objectContaining({
        code: "provider.deepseek.endpoint_nonofficial",
      }),
    );
  });

  it("reports a published index without a live service and detects a missing generation", async () => {
    const { mkdtempSync, writeFileSync, rmSync, existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { SymbolIndexer, peekWorkspaceIndexStatus } = await import("@cobun-oven/context-engine");
    const cwd = mkdtempSync(join(tmpdir(), "cobun-doctor-disk-"));
    const config = ConfigSchema.parse(DEFAULT_CONFIG);
    const options = { exec: () => "", env: {} };
    try {
      expect(buildDoctorSnapshot(cwd, config, options).indexStatus).toBeUndefined();
      expect(existsSync(join(cwd, ".cobun", "index-current"))).toBe(false);
      writeFileSync(join(cwd, "mod.ts"), "export const landmark = 1;");
      const run = await new SymbolIndexer(cwd).index();
      expect(run.status).toBe("published");
      expect(peekWorkspaceIndexStatus(cwd)).toBeUndefined();
      expect(buildDoctorSnapshot(cwd, config, options).indexStatus).toEqual({
        source: "disk",
        state: "published",
        publishedGenerationId: run.generationId,
      });
      expect(buildDoctorReport(cwd, config, options)).toContain("Live freshness unknown");
      rmSync(join(cwd, ".cobun", "index-generations"), { recursive: true });
      const broken = buildDoctorSnapshot(cwd, config, options);
      expect(broken.indexStatus).toMatchObject({ source: "disk", state: "unavailable" });
      expect(broken.issues).toContainEqual(
        expect.objectContaining({ code: "workspace.index.degraded" }),
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("surfaces stale workspace index status without leaking raw paths", async () => {
    const { promises: fsPromises } = await import("node:fs");
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { getWorkspaceRetrievalService } = await import("@cobun-oven/context-engine");
    const cwd = mkdtempSync(join(tmpdir(), "cobun-doctor-index-"));
    const realRename = fsPromises.rename;
    try {
      const target = join(cwd, "mod.ts");
      writeFileSync(target, "export const alpha = 1;");
      const service = getWorkspaceRetrievalService(cwd);
      await service.prepare();
      writeFileSync(target, "export const beta = 2;");
      service.invalidate();
      fsPromises.rename =
        (async (from: Parameters<typeof realRename>[0], to: Parameters<typeof realRename>[1]) => {
          if (String(to).endsWith("index-current")) {
            throw new Error("ENOSPC: Bearer sk-secret-doctor-leak");
          }
          return realRename(from, to);
        }) as typeof fsPromises.rename;
      await service.settle();
      fsPromises.rename = realRename;

      const snapshot = buildDoctorSnapshot(cwd, ConfigSchema.parse(DEFAULT_CONFIG), {
        exec: () => "",
        env: {},
      });
      expect(snapshot.indexStatus).toMatchObject({
        state: "stale",
        lastOutcome: "failed",
        pendingChanges: true,
      });
      expect(snapshot.issues).toContainEqual(
        expect.objectContaining({ code: "workspace.index.degraded", severity: "warning" }),
      );
      expect(JSON.stringify(snapshot)).not.toContain("sk-secret-doctor-leak");
      const text = buildDoctorReport(cwd, ConfigSchema.parse(DEFAULT_CONFIG), {
        exec: () => "",
        env: {},
      });
      expect(text).toContain("Workspace index (stale)");
      expect(text).not.toContain("sk-secret-doctor-leak");
    } finally {
      fsPromises.rename = realRename;
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
