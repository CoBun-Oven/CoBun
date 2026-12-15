import { execSync } from "child_process";
import { existsSync } from "fs";
import { basename, join } from "path";
import picocolors from "picocolors";
import { z } from "zod";
import {
  ConfigLoader,
  DEFAULT_CONFIG,
  discoverAgentProfiles,
  isFullAccessEnabled,
  type CoBunConfig,
} from "@cobun-oven/config";
import {
  DEEPSEEK_V4_CONTEXT_TOKENS,
  DEEPSEEK_FLASH_VERSION,
  DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
  DEEPSEEK_V4_PRO_VERSION,
  getDeepSeekV4ModelProfile,
  isOfficialDeepSeekApi,
} from "@cobun-oven/model-providers";
import { HIDDEN_CHILD_PROCESS_OPTIONS, redactSecrets } from "@cobun-oven/shared";
import { inspectPublishedIndex, peekWorkspaceIndexStatus } from "@cobun-oven/context-engine";
import { ProcessSandboxBackendSchema, detectProcessSandbox } from "@cobun-oven/sandbox";
import { ProviderSession } from "../runtime/oauth/ProviderSession.js";
import { ChatGPTOAuth } from "../runtime/providers/ChatGPTOAuth.js";
import { buildCacheDiagnostics } from "../runtime/CacheDiagnostics.js";
import {
  formatProviderBenchmarkSummary,
  readProviderBenchmarks,
} from "../runtime/ProviderBenchmarks.js";
import {
  describeDeprecatedDeepSeekAliases,
  isDeprecatedDeepSeekAlias,
} from "../runtime/ModelCatalog.js";
import {
  formatProviderProbe,
  probeProviderCapabilities,
  readProviderProbeCache,
} from "../runtime/ProviderDiagnostics.js";
import { createProviderFromConfig } from "../runtime/ProviderFactory.js";
import { readCliVersion } from "../runtime/CliVersion.js";

type DoctorExec = (
  command: string,
  options?: Record<string, unknown>,
) => string;

interface DoctorReportOptions {
  exec?: DoctorExec;
  env?: NodeJS.ProcessEnv;
  sandboxPlatform?: NodeJS.Platform;
  providerProbeText?: string;
  providerProbeOk?: boolean;
  deepseek?: boolean;
}

const DoctorIssueSchema = z.object({
  severity: z.enum(["warning", "error"]),
  code: z.string().regex(/^[a-z0-9_.-]+$/),
  message: z.string().min(1).max(2_000),
  remediation: z.string().min(1).max(2_000),
});

export const DoctorSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string().datetime(),
  status: z.enum(["ok", "warning", "error"]),
  cobun: z.object({
    version: z.string(),
    configSchemaVersion: z.number().int(),
  }),
  runtime: z.object({
    node: z.string(),
    nodeSupported: z.boolean(),
    platform: z.string(),
    architecture: z.string(),
    packageManager: z.string(),
    gitVersion: z.string().nullable(),
    ripgrepVersion: z.string().nullable(),
    gitDirty: z.boolean().nullable(),
  }),
  workspace: z.object({ name: z.string(), pathRedacted: z.literal(true) }),
  provider: z.object({
    id: z.string(),
    type: z.string().nullable(),
    baseUrl: z.string().nullable(),
    apiKeyLoaded: z.boolean(),
    apiKeySource: z.string(),
    deepSeekProfile: z.boolean(),
    deepSeekApiFormat: z.enum([
      "auto",
      "chat-completions",
      "responses",
      "anthropic",
    ]),
    deepSeekFlashVersion: z.string(),
    models: z.record(z.string(), z.string()),
    probe: z.string().nullable(),
  }),
  features: z.object({
    webSearch: z.boolean(),
    mcp: z.boolean(),
    mcpServerCount: z.number().int().nonnegative(),
    skills: z.boolean(),
    automaticCompaction: z.boolean(),
    agentProfiles: z.number().int().nonnegative(),
    agentProfileErrors: z.number().int().nonnegative(),
  }),
  safety: z.object({
    permissionMode: z.enum(["strict", "normal", "auto", "plan"]),
    writeApproval: z.boolean(),
    commandApproval: z.boolean(),
    dangerousCommandBlocking: z.boolean(),
    secretProtection: z.boolean(),
    projectExecutablesTrusted: z.boolean(),
  }),
  capabilityBoundaries: z.object({
    workspaceBoundary: z.boolean(),
    worktreeIsolation: z.literal(true),
    osSandbox: z.boolean(),
    networkIsolation: z.boolean(),
    sandboxBackend: ProcessSandboxBackendSchema,
    sandboxHelperDigest: z.string().nullable(),
    sandboxHelperKeyId: z.string().nullable(),
    sandboxMode: z.enum(["off", "auto", "required"]),
    sandboxNetwork: z.enum(["inherit", "deny", "allow"]),
    sandboxReason: z.string().nullable(),
    /** The authenticated local daemon control plane is shipped by this CLI. */
    localDaemon: z.boolean(),
    /** Cloud/off-machine execution is intentionally a separate product surface. */
    remoteRuntime: z.boolean(),
    acpExternalAgents: z.boolean(),
    externalAgentCount: z.number().int().nonnegative(),
    mcpTasks: z.literal(true),
    mcpResourceSubscriptions: z.literal(true),
    mcpElicitation: z.literal(true),
    mcpSampling: z.literal(true),
    signedExtensions: z.boolean(),
  }),
  indexStatus: z.union([
    z.object({
      source: z.literal("runtime").optional(),
      state: z.enum(["idle", "ready", "stale", "unavailable", "refreshing"]),
      lastOutcome: z.enum(["published", "unchanged", "skipped", "aborted", "failed", "none"]),
      generation: z.number().int().nonnegative(),
      publishedGenerationId: z.string().optional(),
      consecutiveFailures: z.number().int().nonnegative(),
      pendingChanges: z.boolean(),
      degradedReason: z.string().optional(),
    }),
    z.object({
      source: z.literal("disk"),
      state: z.literal("published"),
      publishedGenerationId: z.string().optional(),
    }),
    z.object({
      source: z.literal("disk"),
      state: z.literal("unavailable"),
      degradedReason: z.string(),
    }),
  ]).optional(),
  issues: z.array(DoctorIssueSchema),
});

export type DoctorSnapshot = z.infer<typeof DoctorSnapshotSchema>;

function doctorIndexStatus(cwd: string): DoctorSnapshot["indexStatus"] {
  const live = peekWorkspaceIndexStatus(cwd);
  if (!live || live.state === "idle") {
    const disk = inspectPublishedIndex(cwd);
    if (disk || !live) return disk;
  }
  return {
    source: "runtime",
    state: live.state,
    lastOutcome: live.lastOutcome,
    generation: live.generation,
    consecutiveFailures: live.consecutiveFailures,
    pendingChanges: live.pendingChanges,
    ...(live.publishedGenerationId
      ? { publishedGenerationId: redactSecrets(live.publishedGenerationId).slice(0, 80) }
      : {}),
    ...(live.degradedReason
      ? { degradedReason: redactSecrets(live.degradedReason).slice(0, 240) }
      : {}),
  };
}

function defaultExec(command: string, options: Record<string, unknown> = {}) {
  return execSync(command, {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    ...options,
  }) as string;
}

function commandOutput(
  exec: DoctorExec,
  command: string,
  cwd?: string,
): string | undefined {
  try {
    return exec(command, cwd ? { cwd } : undefined).trim();
  } catch {
    return undefined;
  }
}

function statusLine(ok: boolean, text: string, warn = false): string {
  if (ok) return picocolors.green(`✔ ${text}`);
  return warn ? picocolors.yellow(`⚠️ ${text}`) : picocolors.red(`✖ ${text}`);
}

function packageManager(cwd: string): string {
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  if (existsSync(join(cwd, "bun.lockb"))) return "bun";
  if (existsSync(join(cwd, "package-lock.json"))) return "npm";
  if (existsSync(join(cwd, "package.json"))) return "npm";
  return "unknown";
}

function boolText(value: boolean): string {
  return value ? picocolors.green("on") : picocolors.yellow("off");
}

function providerLooksLikeDeepSeek(providerId: string, config: CoBunConfig) {
  const provider = config.providers[providerId];
  // OAuth profiles use their own adapter regardless of inherited role names.
  if (provider?.oauth) return false;
  const haystack = [
    providerId,
    provider?.type,
    provider?.baseUrl,
    config.models.default,
    config.models.fast,
    config.models.planner,
    config.models.coder,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes("deepseek");
}

function apiKeyLoaded(providerId: string, config: CoBunConfig) {
  const provider = config.providers[providerId];
  if (!provider) return false;
  try {
    if (!provider.oauth) return Boolean(provider.apiKey);
    return provider.oauth === "chatgpt"
      ? new ChatGPTOAuth().hasSession()
      : new ProviderSession(provider.oauth).hasSession();
  } catch {
    return false;
  }
}

function allConfiguredModelNames(config: CoBunConfig): string[] {
  return Array.from(
    new Set(
      Object.values(config.models)
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  );
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}

function sanitizeDiagnosticUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return "[invalid URL]";
  }
}

/** Build a stable, credential-safe snapshot for support automation. */
export function buildDoctorSnapshot(
  cwd: string,
  config: CoBunConfig = ConfigLoader.loadSync(cwd),
  options: DoctorReportOptions = {},
): DoctorSnapshot {
  const exec = options.exec || defaultExec;
  const defaultProvider = config.provider.default;
  const provider = config.providers[defaultProvider];
  let effectiveProviderType = provider?.type || null;
  try {
    effectiveProviderType = createProviderFromConfig(config).type;
  } catch {
    // Keep the configured value so doctor can still diagnose an invalid profile.
  }
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const gitVersion = commandOutput(exec, "git --version", cwd)?.replace(
    /^git version\s+/i,
    "",
  );
  const ripgrepVersion = commandOutput(exec, "rg --version", cwd)
    ?.split("\n")[0]
    ?.replace(/^ripgrep\s+/i, "");
  const gitStatus = commandOutput(exec, "git status --short", cwd);
  const hasApiKey = apiKeyLoaded(defaultProvider, config);
  const isDeepSeekProfile = providerLooksLikeDeepSeek(defaultProvider, config);
  const models = Object.fromEntries(
    Object.entries(config.models).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  const configuredModels = allConfiguredModelNames(config);
  const issues: DoctorSnapshot["issues"] = [];
  const agentSettings = config.agents ?? DEFAULT_CONFIG.agents;
  const profileCatalog = agentSettings.enabled
    ? discoverAgentProfiles(cwd, agentSettings)
    : { profiles: [], diagnostics: [] };
  const profileErrors = profileCatalog.diagnostics.filter(
    (diagnostic) => diagnostic.severity === "error",
  );
  const sandboxCapabilities = detectProcessSandbox({
    platform: options.sandboxPlatform,
    environment: options.env ?? process.env,
    trustRoots: config.security.windowsSandboxTrustRoots,
  });
  const fullAccess = isFullAccessEnabled(config);
  const sandboxMode = fullAccess ? "off" : config.tools.bash.sandbox;
  const sandboxNetwork = fullAccess ? "inherit" : config.tools.bash.network;
  const sandboxReason = fullAccess
    ? "OS process sandboxing is disabled while unrestricted Full Access is active."
    : (sandboxCapabilities.reason ?? null);
  if (profileErrors.length > 0) {
    issues.push({
      severity: "error",
      code: "agent_profiles.invalid",
      message: `${profileErrors.length} Agent Profile manifest(s) failed validation.`,
      remediation: "Run cobun agents validate --json and repair the reported manifests.",
    });
  }

  if (nodeMajor < 24) {
    issues.push({
      severity: "error",
      code: "runtime.node.unsupported",
      message: `Node.js ${process.version} is unsupported.`,
      remediation: "Install Node.js 24 or newer and restart CoBun.",
    });
  }
  if (!gitVersion) {
    issues.push({
      severity: "warning",
      code: "runtime.git.missing",
      message: "Git is unavailable; recovery is limited to filesystem checkpoints.",
      remediation: "Install Git and ensure it is available on PATH.",
    });
  }
  if (!ripgrepVersion) {
    issues.push({
      severity: "warning",
      code: "runtime.ripgrep.missing",
      message: "Ripgrep is unavailable; repository search will use a slower fallback.",
      remediation: "Install ripgrep and ensure rg is available on PATH.",
    });
  }
  if (!provider) {
    issues.push({
      severity: "error",
      code: "provider.missing",
      message: `Default provider ${defaultProvider} is not configured.`,
      remediation: "Choose a configured provider in CoBun configuration.",
    });
  } else if (provider.oauth && !hasApiKey) {
    issues.push({
      severity: "error",
      code: "provider.oauth.missing",
      message: "Provider authorization is missing.",
      remediation: "Reconnect in Settings → OAuth.",
    });
  } else if (provider.type !== "ollama" && !hasApiKey) {
    issues.push({
      severity: "error",
      code: "provider.api_key.missing",
      message: `No credential is available from ${
        provider.apiKeyEnv || "the configured provider key"
      }.`,
      remediation: "Run cobun login or set the configured credential environment variable.",
    });
  }
  const deprecatedAliases = isDeepSeekProfile
    ? configuredModels.filter(isDeprecatedDeepSeekAlias)
    : [];
  if (deprecatedAliases.length > 0) {
    issues.push({
      severity: "warning",
      code: "provider.deepseek.alias_deprecated",
      message: `Deprecated DeepSeek aliases are configured: ${deprecatedAliases.join(", ")}.`,
      remediation: "Replace legacy aliases with deepseek-flash or deepseek-v4-pro.",
    });
  }
  if (
    isDeepSeekProfile
    && provider?.baseUrl
    && !isOfficialDeepSeekApi(provider.baseUrl)
    && provider.deepSeekApiFormat === undefined
  ) {
    issues.push({
      severity: "warning",
      code: "provider.deepseek.endpoint_nonofficial",
      message:
        "The active DeepSeek profile uses a compatible endpoint without an explicit API format.",
      remediation:
        "Confirm the gateway contract, then set deepSeekApiFormat to auto, chat-completions, responses, or anthropic.",
    });
  }
  if (config.tools.mcp.enabled && Object.keys(config.mcpServers).length === 0) {
    issues.push({
      severity: "warning",
      code: "mcp.servers.empty",
      message: "MCP is enabled but no servers are configured.",
      remediation: "Configure an MCP server or disable MCP until one is needed.",
    });
  }
  if (options.providerProbeOk === false) {
    issues.push({
      severity: "error",
      code: "provider.probe.failed",
      message: "The live provider capability probe failed.",
      remediation: "Check the endpoint, credential, model name, proxy, and network access.",
    });
  }
  if (sandboxMode === "required" && !sandboxCapabilities.native) {
    issues.push({
      severity: "error",
      code: "sandbox.required_unavailable",
      message: `Required OS process sandboxing is unavailable: ${
        sandboxCapabilities.reason ?? "no native backend"
      }`,
      remediation: process.platform === "win32"
        ? "Install and configure the signed Windows AppContainer helper contract, or change tools.bash.sandbox only after reviewing the isolation requirement."
        : "Install a supported native sandbox backend, or change tools.bash.sandbox only after reviewing the isolation requirement.",
    });
  }

  const rawIndexStatus = doctorIndexStatus(cwd);
  if (
    rawIndexStatus && (rawIndexStatus.state === "stale" || rawIndexStatus.state === "unavailable")
  ) {
    issues.push({
      severity: "warning",
      code: "workspace.index.degraded",
      message: redactSecrets(
        rawIndexStatus.degradedReason || `Workspace index is ${rawIndexStatus.state}.`,
      ).slice(0, 500),
      remediation:
        "Check disk space and file permissions in .cobun/cache, or re-run indexing after resolving concurrent writers.",
    });
  }

  const status = issues.some((issue) => issue.severity === "error")
    ? "error"
    : issues.length > 0
    ? "warning"
    : "ok";
  const probe = options.providerProbeText
    ? redactSecrets(stripAnsi(options.providerProbeText)).slice(0, 2_000)
    : null;

  return DoctorSnapshotSchema.parse({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    status,
    cobun: {
      version: readCliVersion(),
      configSchemaVersion: config.schemaVersion,
    },
    runtime: {
      node: process.version,
      nodeSupported: nodeMajor >= 24,
      platform: process.platform,
      architecture: process.arch,
      packageManager: packageManager(cwd),
      gitVersion: gitVersion || null,
      ripgrepVersion: ripgrepVersion || null,
      gitDirty: gitStatus === undefined ? null : gitStatus.length > 0,
    },
    workspace: {
      name: basename(cwd) || "workspace",
      pathRedacted: true,
    },
    provider: {
      id: defaultProvider,
      type: effectiveProviderType,
      baseUrl: sanitizeDiagnosticUrl(provider?.baseUrl),
      apiKeyLoaded: hasApiKey,
      apiKeySource: provider?.oauth
        ? provider.oauth + " OAuth"
        : provider?.apiKeyEnv || "configured provider key",
      deepSeekProfile: isDeepSeekProfile,
      deepSeekApiFormat: provider?.deepSeekApiFormat || "chat-completions",
      deepSeekFlashVersion: DEEPSEEK_FLASH_VERSION,
      models,
      probe,
    },
    features: {
      webSearch: config.tools.webSearch.enabled,
      mcp: config.tools.mcp.enabled,
      mcpServerCount: Object.keys(config.mcpServers).length,
      skills: config.skills.enabled,
      automaticCompaction: config.context.autoCompact,
      agentProfiles: profileCatalog.profiles.length,
      agentProfileErrors: profileErrors.length,
    },
    safety: {
      permissionMode: config.permissions.mode,
      writeApproval: config.permissions.requireApprovalForWrite,
      commandApproval: config.permissions.requireApprovalForBash,
      dangerousCommandBlocking: config.permissions.blockDangerousCommands,
      secretProtection: config.permissions.protectSecrets,
      projectExecutablesTrusted: config.security.trustProjectExecutables,
    },
    capabilityBoundaries: {
      workspaceBoundary: !fullAccess,
      worktreeIsolation: true,
      osSandbox: sandboxMode !== "off" && sandboxCapabilities.native,
      networkIsolation: sandboxMode !== "off"
        && sandboxNetwork === "deny"
        && sandboxCapabilities.networkIsolation,
      sandboxBackend: sandboxCapabilities.selectedBackend,
      sandboxHelperDigest: sandboxCapabilities.helperDigest ?? null,
      sandboxHelperKeyId: sandboxCapabilities.helperKeyId ?? null,
      sandboxMode,
      sandboxNetwork,
      sandboxReason,
      // This reports capability availability, not whether a daemon process is
      // currently running. `cobun daemon status` is the authoritative liveness
      // check and must not be hidden inside a synchronous doctor snapshot.
      localDaemon: true,
      remoteRuntime: false,
      acpExternalAgents: true,
      externalAgentCount: Object.keys(config.externalAgents).length,
      mcpTasks: true,
      mcpResourceSubscriptions: true,
      mcpElicitation: true,
      mcpSampling: true,
      signedExtensions: Object.keys(config.security.extensionTrustRoots).length > 0,
    },
    ...(rawIndexStatus ? { indexStatus: rawIndexStatus } : {}),
    issues,
  });
}

function buildDeepSeekDoctorSection(cwd: string, config: CoBunConfig): string {
  const providerId = config.provider.default;
  const provider = config.providers[providerId];
  const models = allConfiguredModelNames(config);
  const deprecatedAliases = models.filter(isDeprecatedDeepSeekAlias);
  const deepseekV4Models = models.filter((model) => {
    const profile = getDeepSeekV4ModelProfile(model);
    return profile && !profile.legacyAlias;
  });
  const targetModel = config.models.default;
  const benchmarks = readProviderBenchmarks(cwd).filter(
    (item) => item.providerId === providerId && item.model === targetModel,
  );
  const successfulBenchmarks = benchmarks.filter((item) => !item.error);
  const cacheReference = successfulBenchmarks.find(
    (item) => item.cacheInputTokens >= 512,
  );
  const matchingCacheProfile = cacheReference
    ? successfulBenchmarks.filter(
      (item) =>
        item.cacheInputTokens >= 512
        && item.promptHash === cacheReference.promptHash
        && item.thinkingMode === cacheReference.thinkingMode,
    )
    : [];
  // History is newest-first. Exclude the oldest baseline when repeats exist.
  const recentCacheHits = matchingCacheProfile.length > 1
    ? matchingCacheProfile.slice(0, -1)
    : matchingCacheProfile;
  const avgCacheHit = recentCacheHits.length > 0
    ? recentCacheHits.reduce((sum, item) => sum + item.cacheHitRate, 0)
      / recentCacheHits.length
    : undefined;
  const latestFirstDelta = successfulBenchmarks.find(
    (item) => typeof item.firstDeltaMs === "number",
  )?.firstDeltaMs;
  const lines = ["", picocolors.bold("DeepSeek Official Alignment")];

  lines.push(
    statusLine(
      providerLooksLikeDeepSeek(providerId, config),
      "Default provider/model profile targets DeepSeek.",
      true,
    ),
  );
  lines.push(
    statusLine(
      Boolean(provider?.baseUrl && isOfficialDeepSeekApi(provider.baseUrl)),
      provider?.baseUrl
        ? `Base URL is ${provider.baseUrl}.`
        : "Provider base URL is not configured.",
      true,
    ),
  );
  lines.push(
    statusLine(
      deprecatedAliases.length === 0,
      describeDeprecatedDeepSeekAliases(models),
      true,
    ),
  );
  lines.push(
    statusLine(
      deepseekV4Models.length > 0,
      deepseekV4Models.length > 0
        ? `DeepSeek V4 model roles: ${deepseekV4Models.join(", ")}.`
        : "No DeepSeek V4 flash/pro model role detected.",
      true,
    ),
  );
  lines.push(
    statusLine(
      provider?.type === "openai-compatible"
        || provider?.type === "anthropic-compatible",
      `Provider type ${provider?.type || "missing"} supports DeepSeek-compatible routing.`,
      true,
    ),
  );
  lines.push(
    picocolors.gray(
      `● Model profiles: Flash=${DEEPSEEK_FLASH_VERSION}; Pro=${DEEPSEEK_V4_PRO_VERSION}; ${
        DEEPSEEK_V4_CONTEXT_TOKENS.toLocaleString("en-US")
      } context tokens and ${
        DEEPSEEK_V4_MAX_OUTPUT_TOKENS.toLocaleString("en-US")
      } maximum output tokens.`,
    ),
  );
  lines.push(
    picocolors.gray(
      `● CoBun V4 policy: Flash=${
        config.agent?.fastMaxOutputTokens ?? 32768
      } output tokens with native high/max task-adaptive thinking; Pro=${
        config.agent?.maxOutputTokens ?? 16384
      } with high/max thinking.`,
    ),
  );
  lines.push(
    picocolors.gray(
      `● DeepSeek API format: ${
        provider?.deepSeekApiFormat ?? "chat-completions"
      }. The official endpoint uses Chat Completions in auto mode; explicit Responses remains available for gateways that implement it.`,
    ),
  );
  lines.push(
    latestFirstDelta !== undefined
      ? picocolors.gray(
        `● Recent ${targetModel} first model delta: ${latestFirstDelta}ms (local observation, not an official SLA).`,
      )
      : picocolors.gray(
        `● No recent ${targetModel} latency sample. Run cobun bench --model ${targetModel} --repeat 3.`,
      ),
  );
  lines.push(
    avgCacheHit !== undefined
      ? picocolors.gray(
        `● Latest repeated-prefix cache average for ${targetModel}: ${
          Math.round(avgCacheHit * 100)
        }% (${recentCacheHits.length} repeated sample(s)).`,
      )
      : picocolors.gray(
        `● No comparable repeated-prefix cache samples for ${targetModel}. Run cobun bench --model ${targetModel} --cache-profile --repeat 3.`,
      ),
  );
  lines.push(
    picocolors.gray(
      "● Cache policy: automatic persisted request boundaries, byte-stable prefixes, no synthetic primer/keepalive traffic, and a workspace-stable user_id.",
    ),
  );
  return lines.join("\n");
}

export function buildDoctorReport(
  cwd: string,
  config: CoBunConfig = ConfigLoader.loadSync(cwd),
  options: DoctorReportOptions = {},
): string {
  const exec = options.exec || defaultExec;
  const env = options.env || process.env;
  const lines: string[] = [];
  const defaultProvider = config.provider.default;
  const provider = config.providers[defaultProvider];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const gitVersion = commandOutput(exec, "git --version", cwd);
  const rgVersion = commandOutput(exec, "rg --version", cwd)?.split("\n")[0];
  const gitStatus = commandOutput(exec, "git status --short", cwd);
  const webSearch = config.tools.webSearch;
  const skills = config.skills;
  const agentSettings = config.agents ?? DEFAULT_CONFIG.agents;
  const mcpServers = Object.keys(config.mcpServers || {});
  const providerKeyName = provider?.apiKeyEnv || "configured provider key";
  const hasApiKey = apiKeyLoaded(defaultProvider, config);
  const tavilyKeyName = webSearch.tavilyApiKeyEnv || "TAVILY_API_KEY";
  const searxngConfigured = webSearch.searxngUrls.length > 0
    || Boolean(env.COBUN_SEARXNG_URL || env.SEARXNG_URL);
  const isDeepSeekProfile = providerLooksLikeDeepSeek(defaultProvider, config);
  const sandboxCapabilities = detectProcessSandbox({
    platform: options.sandboxPlatform,
    environment: env,
    trustRoots: config.security.windowsSandboxTrustRoots,
  });
  const fullAccess = isFullAccessEnabled(config);
  const sandboxMode = fullAccess ? "off" : config.tools.bash.sandbox;
  const sandboxNetwork = fullAccess ? "inherit" : config.tools.bash.network;
  const sandboxReason = fullAccess
    ? "disabled while unrestricted Full Access is active"
    : (sandboxCapabilities.reason
      ?? "workspace/worktree boundaries remain active");

  lines.push(picocolors.bold("CoBun Diagnostics"));
  lines.push("");
  lines.push(picocolors.bold("Runtime"));
  lines.push(
    statusLine(
      nodeMajor >= 24,
      `Node.js ${process.version}${nodeMajor >= 24 ? " supported" : " requires v24+"}`,
    ),
  );
  lines.push(
    gitVersion
      ? picocolors.green(`✔ Git ${gitVersion.replace(/^git version\s+/i, "")}`)
      : picocolors.yellow(
        "⚠️ Git not found; checkpoint fallback will be filesystem-only.",
      ),
  );
  lines.push(
    rgVersion
      ? picocolors.green(`✔ Ripgrep ${rgVersion.replace(/^ripgrep\s+/i, "")}`)
      : picocolors.yellow(
        "⚠️ Ripgrep not found; code search will use slower fallback scanning.",
      ),
  );
  lines.push(`● Workspace: ${picocolors.cyan(cwd)}`);
  lines.push(`● Package manager: ${picocolors.cyan(packageManager(cwd))}`);
  if (gitStatus !== undefined) {
    lines.push(
      gitStatus
        ? picocolors.yellow("⚠️ Git workspace has local changes.")
        : picocolors.green("✔ Git workspace is clean."),
    );
  }

  lines.push("");
  lines.push(picocolors.bold("Models"));
  lines.push(`● Provider: ${picocolors.cyan(defaultProvider)}`);
  lines.push(
    provider
      ? picocolors.green(`✔ Provider type: ${provider.type}`)
      : picocolors.red(`✖ Provider config missing: ${defaultProvider}`),
  );
  if (provider?.baseUrl) {
    lines.push(`● Base URL: ${picocolors.cyan(provider.baseUrl)}`);
  }
  lines.push(
    statusLine(
      hasApiKey || provider?.type === "ollama",
      provider?.oauth
        ? (hasApiKey ? "OAuth session saved." : "Reconnect in Settings → OAuth.")
        : provider?.type === "ollama"
        ? "API key not required for Ollama."
        : hasApiKey
        ? `API key loaded from ${providerKeyName}.`
        : `API key not found in ${providerKeyName}; run \`cobun login\` or set the environment variable.`,
    ),
  );
  lines.push(
    statusLine(
      isDeepSeekProfile,
      isDeepSeekProfile
        ? "DeepSeek V4 automatic-cache profile is active."
        : "Default provider is not DeepSeek; DeepSeek cache benefits may not apply.",
      true,
    ),
  );
  lines.push(
    `● Roles: default=${picocolors.cyan(config.models.default)}, fast=${
      picocolors.cyan(
        config.models.fast,
      )
    }, planner=${picocolors.cyan(config.models.planner)}, coder=${
      picocolors.cyan(
        config.models.coder,
      )
    }, reviewer=${picocolors.cyan(config.models.reviewer)}, summarizer=${
      picocolors.cyan(config.models.summarizer)
    }`,
  );
  lines.push(
    `● Agent team: ${
      picocolors.cyan(config.agent.teamPreset)
    } · review attempts=${config.agent.maxReviewAttempts} · concurrency=${config.agent.maxReviewConcurrency}`,
  );
  if (options.providerProbeText) {
    lines.push(options.providerProbeText);
  } else {
    const cachedProbe = readProviderProbeCache(cwd).find(
      (item) =>
        item.providerId === defaultProvider
        && item.model === config.models.default,
    );
    if (cachedProbe) {
      lines.push(picocolors.gray(formatProviderProbe(cachedProbe)));
    } else {
      lines.push(
        picocolors.gray(
          "● Provider probe: no cached result yet. Run `cobun doctor --probe` to test streaming and usage support.",
        ),
      );
    }
  }
  lines.push(
    formatProviderBenchmarkSummary(cwd, defaultProvider, config.models.default),
  );

  lines.push("");
  lines.push(picocolors.bold("Tools"));
  lines.push(
    `● Bash: ${boolText(config.tools.bash.enabled)} timeout=${config.tools.bash.timeoutMs}ms`,
  );
  lines.push(
    `● Web search: ${boolText(webSearch.enabled)} provider=${
      picocolors.cyan(
        webSearch.provider,
      )
    } maxResults=${webSearch.maxResults} timeout=${webSearch.timeoutMs}ms`,
  );
  lines.push(
    statusLine(
      webSearch.enabled,
      "Realtime lookup enabled; weather queries use direct Open-Meteo first.",
      true,
    ),
  );
  lines.push(
    statusLine(
      searxngConfigured
        || Boolean(env[tavilyKeyName])
        || webSearch.provider !== "auto",
      `Search backend configured: searxng=${searxngConfigured ? "yes" : "no"}, tavilyKey=${
        env[tavilyKeyName] ? "yes" : "no"
      }, fallback=${webSearch.provider}.`,
      true,
    ),
  );
  lines.push(
    `● MCP: ${boolText(config.tools.mcp.enabled)} servers=${mcpServers.length}`,
  );

  lines.push("");
  lines.push(picocolors.bold("Skills"));
  lines.push(
    `● Skills: ${boolText(skills.enabled)} activation=${
      picocolors.cyan(
        skills.activation,
      )
    } maxActive=${skills.maxActive} maxBytes=${skills.maxSkillBytes} maxAutoBytes=${skills.maxAutoSkillBytes}`,
  );
  lines.push(
    `● Skill dirs: ${skills.directories.map((dir) => picocolors.cyan(dir)).join(", ")}`,
  );

  const agentProfiles = agentSettings.enabled
    ? discoverAgentProfiles(cwd, agentSettings)
    : { profiles: [], diagnostics: [] };
  lines.push("");
  lines.push(picocolors.bold("Agent Profiles"));
  lines.push(
    `● Profiles: ${
      boolText(agentSettings.enabled)
    } discovered=${agentProfiles.profiles.length} errors=${
      agentProfiles.diagnostics.filter((item) => item.severity === "error").length
    }`,
  );
  lines.push(
    `● Profile dirs: ${agentSettings.directories.map((dir) => picocolors.cyan(dir)).join(", ")}`,
  );

  lines.push("");
  lines.push(picocolors.bold("Safety & Context"));
  lines.push(
    `● Mode: ${picocolors.cyan(config.permissions.mode)} writeApproval=${
      boolText(
        config.permissions.requireApprovalForWrite,
      )
    } bashApproval=${boolText(config.permissions.requireApprovalForBash)}`,
  );
  lines.push(
    `● Guards: dangerous=${boolText(config.permissions.blockDangerousCommands)} secrets=${
      boolText(
        config.permissions.protectSecrets,
      )
    }`,
  );
  lines.push(
    `● Context: maxFiles=${config.context.maxFilesToIndex} maxFile=${config.context.maxFileSizeKb}KB autoCompact=${
      boolText(
        config.context.autoCompact,
      )
    } threshold=${config.context.compactThreshold}`,
  );

  lines.push("");
  lines.push(picocolors.bold("Capability Boundaries"));
  lines.push(
    sandboxCapabilities.native && sandboxMode !== "off"
      ? picocolors.green(
        `✔ OS process sandbox: ${sandboxCapabilities.selectedBackend} · network=${sandboxNetwork} · mode=${sandboxMode}`,
      )
      : picocolors.yellow(
        `⚠️ OS process sandbox: ${
          sandboxMode === "off"
            ? (fullAccess ? "disabled by Full Access" : "disabled by configuration")
            : "unavailable"
        } · ${sandboxReason}`,
      ),
  );
  lines.push(
    picocolors.gray(
      "● MCP Tasks and resource subscriptions are supported when advertised by a server; elicitation and sampling remain explicit input-required boundaries.",
    ),
  );
  lines.push(
    picocolors.gray(
      "● Authenticated local daemon control is available via cobun daemon start; cloud/off-machine execution is not enabled. ACP external agents are available when configured, and signed extension execution requires configured trust roots. Full Access still means complete host permissions.",
    ),
  );

  const indexStatus = doctorIndexStatus(cwd);
  if (indexStatus && (indexStatus.state === "stale" || indexStatus.state === "unavailable")) {
    lines.push(
      picocolors.yellow(
        `⚠️ Workspace index (${indexStatus.state}): ${
          redactSecrets(indexStatus.degradedReason || "degraded")
        }`,
      ),
    );
  } else if (indexStatus?.state === "published") {
    lines.push(
      picocolors.gray(
        `● Workspace index published on disk (${
          indexStatus.publishedGenerationId ?? "legacy layout"
        }). Live freshness unknown.`,
      ),
    );
  }
  lines.push("");
  lines.push(picocolors.bold("Prompt Cache"));
  lines.push(buildCacheDiagnostics(cwd));
  if (options.deepseek || isDeepSeekProfile) {
    lines.push(buildDeepSeekDoctorSection(cwd, config));
  }

  return lines.join("\n");
}

export async function runDoctor(
  cwd: string,
  options: {
    probe?: boolean;
    deepseek?: boolean;
    json?: boolean;
    strict?: boolean;
    provider?: string;
  } = {},
): Promise<void> {
  const config = ConfigLoader.loadSync(
    cwd,
    options.provider ? { provider: { default: options.provider } } : undefined,
  );
  let providerProbeText: string | undefined;
  let providerProbeOk: boolean | undefined;
  if (options.probe) {
    try {
      const provider = createProviderFromConfig(config);
      providerProbeText = formatProviderProbe(
        await probeProviderCapabilities(cwd, config, provider),
      );
      providerProbeOk = true;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      providerProbeText = picocolors.red(
        `Provider probe failed: ${redactSecrets(message)}`,
      );
      providerProbeOk = false;
    }
  }
  const reportOptions = {
    providerProbeText,
    providerProbeOk,
    deepseek: !!options.deepseek,
  };
  const snapshot = buildDoctorSnapshot(cwd, config, reportOptions);
  console.log(
    options.json
      ? JSON.stringify(snapshot, null, 2)
      : buildDoctorReport(cwd, config, reportOptions),
  );
  if (options.strict && snapshot.status !== "ok") process.exitCode = 1;
}
