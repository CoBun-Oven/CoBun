import { MAX_INDEXED_FILES, REASONING_EFFORTS } from "@cobun-oven/shared";
import { z } from "zod";
import { CoBunLanguageSchema } from "./language.js";
import { AgentProfileSettingsSchema } from "./AgentProfiles.js";
import { LifecycleHooksSchema } from "./LifecycleHooks.js";

export {
  COBUN_LIFECYCLE_HOOK_EVENTS,
  LifecycleHookCommandSchema,
  LifecycleHookEventSchema,
  LifecycleHooksSchema,
} from "./LifecycleHooks.js";

export const COBUN_CONFIG_SCHEMA_VERSION = 1 as const;
export const DEFAULT_AGENT_MAX_ITERATIONS = 200;
export const MAX_AGENT_MAX_ITERATIONS = 1000;

const WebSearchProviderSchema = z.enum([
  "auto",
  "searxng",
  "tavily",
  "bing",
  "duckduckgo",
  "deepseek",
]);

const EnvironmentVariableNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const HttpHeaderNameSchema = z
  .string()
  .max(256)
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
const HttpHeaderValueSchema = z
  .string()
  .max(16_384)
  .refine((value) => !/[\r\n]/.test(value));
const HttpHeadersSchema = z
  .record(HttpHeaderNameSchema, HttpHeaderValueSchema)
  .superRefine((value, context) => {
    if (Object.keys(value).length > 200) {
      context.addIssue({
        code: "custom",
        message: "headers cannot contain more than 200 entries.",
      });
    }
  });

const ModelKindSchema = z.enum([
  "chat",
  "embedding",
  "image",
  "video",
  "audio",
  "search",
  "rerank",
  "unknown",
]);

const ModelCapabilitiesConfigSchema = z.object({
  streaming: z.boolean().optional(),
  toolCalls: z.boolean().optional(),
  jsonMode: z.boolean().optional(),
  thinking: z.boolean().optional(),
  vision: z.boolean().optional(),
  maxImages: z.number().int().positive().max(64).optional(),
  maxImageBytes: z
    .number()
    .int()
    .positive()
    .max(50 * 1024 * 1024)
    .optional(),
  promptCaching: z.boolean().optional(),
  promptCacheKey: z.boolean().optional(),
  maxContextTokens: z.number().int().positive().max(10_000_000).optional(),
  maxInputTokens: z.number().int().positive().max(10_000_000).optional(),
  webSearch: z.boolean().optional(),
  maxOutputTokens: z.number().int().positive().max(10_000_000).optional(),
  kind: ModelKindSchema.optional(),
  inputModalities: z.array(z.string().min(1).max(64)).max(16).optional(),
  outputModalities: z.array(z.string().min(1).max(64)).max(16).optional(),
  apiFormats: z
    .array(z.enum(["chat-completions", "responses", "anthropic"]))
    .max(4)
    .optional(),
  reasoningEfforts: z
    .array(z.enum(REASONING_EFFORTS))
    .max(REASONING_EFFORTS.length)
    .optional(),
  parallelToolCalls: z.boolean().optional(),
  modelVersion: z.string().min(1).max(256).optional(),
  effectiveContextWindowPercent: z.number().positive().max(1).optional(),
});
const ModelCapabilitiesMapSchema = z
  .record(z.string().min(1).max(1024), ModelCapabilitiesConfigSchema)
  .superRefine((value, context) => {
    if (Object.keys(value).length > 1_000) {
      context.addIssue({
        code: "custom",
        message: "modelCapabilities cannot contain more than 1000 entries.",
      });
    }
  });
const ExtraBodySchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, context) => {
    if (Object.keys(value).length > 1_000) {
      context.addIssue({
        code: "custom",
        message: "extraBody cannot contain more than 1000 top-level entries.",
      });
    }
  });

/** Account-specific media permissions returned by the prepaid Hearth gateway. */
export const HearthMediaSchema = z.object({
  image: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/)).max(1000),
  video: z.array(z.literal("hearth-video")).max(1),
});

export const ProviderConfigSchema = z.object({
  hearthMedia: HearthMediaSchema.optional(),
  oauth: z.enum(["chatgpt", "minimax-cn", "minimax", "huggingface", "openrouter"]).optional(),
  type: z.enum([
    "openai",
    "anthropic",
    "openai-compatible",
    "anthropic-compatible",
    "deepseek",
    "ollama",
  ]),
  baseUrl: z.string().url().max(4096).optional(),
  apiKeyEnv: EnvironmentVariableNameSchema.optional(),
  apiKey: z.string().min(1).max(16384).optional(),
  apiKeyHeader: HttpHeaderNameSchema.optional(),
  apiKeyPrefix: z
    .string()
    .max(1024)
    .refine((value) => !/[\r\n]/.test(value))
    .optional(),
  headers: HttpHeadersSchema.optional(),
  models: z.array(z.string().min(1).max(1024)).max(1000).optional(),
  // Keep discovery replaceable. A manual ID can also occur in the current catalog.
  manualModels: z.array(z.string().trim().min(1).max(200)).max(1000).optional(),
  hiddenModels: z.array(z.string().trim().min(1).max(1024)).max(1000).optional(),
  modelSource: z.literal("manual").optional(),
  requestTimeoutMs: z.number().int().min(1000).max(600000).optional(),
  streamTimeoutMs: z.number().int().min(1000).max(600000).optional(),
  totalTimeoutMs: z.number().int().min(1000).max(900000).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  disablePreheat: z.boolean().optional(),
  deepSeekFiles: z.boolean().optional(),
  apiFormat: z.enum(["auto", "chat-completions", "responses"]).optional(),
  deepSeekApiFormat: z
    .enum(["auto", "chat-completions", "responses", "anthropic"])
    .optional(),
  extraBody: ExtraBodySchema.optional(),
  capabilities: ModelCapabilitiesConfigSchema.optional(),
  modelCapabilities: ModelCapabilitiesMapSchema.optional(),
});

const ProvidersSchema = z
  .record(z.string().min(1).max(256), ProviderConfigSchema)
  .superRefine((value, context) => {
    if (Object.keys(value).length > 100) {
      context.addIssue({
        code: "custom",
        message: "providers cannot contain more than 100 entries.",
      });
    }
  });

export const McpServerConfigBaseSchema = z.object({
  transport: z.enum(["stdio", "streamable-http"]).prefault("stdio"),
  command: z.string().min(1).max(4096).optional(),
  args: z.array(z.string().max(20_000)).max(200).prefault([]),
  env: z
    .record(EnvironmentVariableNameSchema, z.string().max(100_000))
    .optional(),
  inheritEnv: z.array(EnvironmentVariableNameSchema).max(200).prefault([]),
  url: z.string().url().max(4096).optional(),
  headers: HttpHeadersSchema.prefault({}),
  bearerTokenEnv: EnvironmentVariableNameSchema.optional(),
  requestTimeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  recovery: z
    .object({
      enabled: z.boolean().prefault(true),
      maxAttempts: z.number().int().min(0).max(10).prefault(3),
      windowMs: z.number().int().min(1_000).max(3_600_000).prefault(60_000),
      initialBackoffMs: z.number().int().min(25).max(30_000).prefault(250),
      maxBackoffMs: z.number().int().min(25).max(120_000).prefault(4_000),
    })
    .refine((value) => value.maxBackoffMs >= value.initialBackoffMs, {
      message: "maxBackoffMs must be greater than or equal to initialBackoffMs.",
      path: ["maxBackoffMs"],
    })
    .prefault({}),
  oauth: z
    .object({
      mode: z
        .enum(["client_credentials", "authorization_code"])
        .prefault("client_credentials"),
      tokenUrl: z.string().url().max(4096),
      authorizationUrl: z.string().url().max(4096).optional(),
      clientIdEnv: EnvironmentVariableNameSchema,
      clientSecretEnv: EnvironmentVariableNameSchema.optional(),
      scope: z.string().max(1000).optional(),
      audience: z.string().max(1000).optional(),
    })
    .optional(),
  resources: z
    .object({
      enabled: z.boolean().prefault(true),
    })
    .prefault({ enabled: true }),
  prompts: z
    .object({
      enabled: z.boolean().prefault(true),
    })
    .prefault({ enabled: true }),
  interactions: z
    .object({
      /** Permit the server to request user input through form/URL elicitation. */
      elicitation: z.boolean().prefault(true),
      /** Permit the server to use the active host model for sampling. */
      sampling: z.boolean().prefault(true),
      /** Permit the server to ask for the workspace roots exposed by CoBun. */
      roots: z.boolean().prefault(true),
    })
    .prefault({ elicitation: true, sampling: true, roots: true }),
  tools: z
    .record(
      z.string(),
      z.object({
        risk: z
          .enum(["read", "write", "execute", "dangerous", "network"])
          .prefault("execute"),
      }),
    )
    .prefault({}),
});

export const McpServerConfigSchema = McpServerConfigBaseSchema.superRefine(
  (value, context) => {
    for (
      const [path, collection, limit] of [
        ["env", value.env, 200],
        ["tools", value.tools, 1_000],
      ] as const
    ) {
      if (collection && Object.keys(collection).length > limit) {
        context.addIssue({
          code: "custom",
          path: [path],
          message: `${path} cannot contain more than ${limit} entries.`,
        });
      }
    }
    if (value.transport === "stdio" && !value.command) {
      context.addIssue({
        code: "custom",
        path: ["command"],
        message: "stdio MCP servers require a command.",
      });
    }
    if (value.transport === "streamable-http" && !value.url) {
      context.addIssue({
        code: "custom",
        path: ["url"],
        message: "streamable-http MCP servers require a URL.",
      });
    }
    if (value.oauth) {
      if (
        value.oauth.mode === "client_credentials"
        && !value.oauth.clientSecretEnv
      ) {
        context.addIssue({
          code: "custom",
          path: ["oauth", "clientSecretEnv"],
          message: "client_credentials OAuth requires clientSecretEnv.",
        });
      }
      if (
        value.oauth.mode === "authorization_code"
        && !value.oauth.authorizationUrl
      ) {
        context.addIssue({
          code: "custom",
          path: ["oauth", "authorizationUrl"],
          message: "authorization_code OAuth requires authorizationUrl.",
        });
      }
    }
  },
);

/** External ACP agents are separate processes with their own auth and tools. */
export const ExternalAgentConfigSchema = z
  .object({
    command: z.string().trim().min(1).max(4_096),
    args: z.array(z.string().max(20_000)).max(200).prefault([]),
    env: z
      .record(EnvironmentVariableNameSchema, z.string().max(100_000))
      .prefault({}),
    inheritEnv: z.array(EnvironmentVariableNameSchema).max(200).prefault([]),
    enabled: z.boolean().prefault(true),
    requestTimeoutMs: z
      .number()
      .int()
      .min(1_000)
      .max(3_600_000)
      .prefault(600_000),
    permissionPolicy: z.enum(["ask", "deny"]).prefault("ask"),
  })
  .strict();

const ExternalAgentsSchema = z
  .record(z.string().min(1).max(256), ExternalAgentConfigSchema)
  .superRefine((value, context) => {
    if (Object.keys(value).length > 100) {
      context.addIssue({
        code: "custom",
        message: "externalAgents cannot contain more than 100 entries.",
      });
    }
  });

const McpServersSchema = z
  .record(z.string().min(1).max(256), McpServerConfigSchema)
  .superRefine((value, context) => {
    if (Object.keys(value).length > 100) {
      context.addIssue({
        code: "custom",
        message: "mcpServers cannot contain more than 100 entries.",
      });
    }
  });

const ModelRateSchema = z.object({
  inputCostPer1M: z.number().finite().nonnegative().prefault(0),
  outputCostPer1M: z.number().finite().nonnegative().prefault(0),
  cacheReadCostPer1M: z.number().finite().nonnegative().optional(),
  // Adapters without a separate configured cache write rate use the base input rate.
  cacheWriteCostPer1M: z.number().finite().nonnegative().optional(),
});

export const ModelPriceSchema = ModelRateSchema.extend({
  scheduled: z
    .object({
      effectiveAt: z.string().datetime({ offset: true }),
      peakHoursUtc: z
        .array(z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/))
        .max(24),
      // Omission preserves the existing daily schedule for custom providers.
      peakDaysUtc: z.array(z.number().int().min(0).max(6)).max(7).optional(),
      offPeakDatesUtc: z.array(z.string().date()).max(3660).optional(),
      peak: ModelRateSchema,
      offPeak: ModelRateSchema,
    })
    .optional(),
});

export const PricingTableSchema = z
  .record(z.string().min(1).max(1024), ModelPriceSchema)
  .superRefine((value, context) => {
    if (Object.keys(value).length > 10_000) {
      context.addIssue({
        code: "custom",
        message: "pricing cannot contain more than 10000 entries.",
      });
    }
  });

export const ConfigSchema = z.object({
  schemaVersion: z.literal(COBUN_CONFIG_SCHEMA_VERSION).prefault(1),
  name: z.string().min(1).max(256).prefault("cobun-project"),
  editor: z.string().min(1).max(4096).prefault("notepad.exe"),
  autoCommit: z.boolean().prefault(false),
  language: CoBunLanguageSchema.prefault("en"),
  security: z
    .object({
      trustProjectExecutables: z.boolean().prefault(false),
      encryptCheckpoints: z.boolean().prefault(true),
      extensionTrustRoots: z
        .record(z.string(), z.string().min(1).max(16_384))
        .refine((value) => Object.keys(value).length <= 50, {
          message: "extensionTrustRoots cannot contain more than 50 keys.",
        })
        .prefault({}),
      requireSignedAcpRegistry: z.boolean().prefault(false),
      acpRegistryTrustRoots: z
        .record(z.string(), z.string().min(1).max(16_384))
        .refine((value) => Object.keys(value).length <= 50, {
          message: "acpRegistryTrustRoots cannot contain more than 50 keys.",
        })
        .prefault({}),
      /** Ed25519 roots used only to authenticate the Windows sandbox helper. */
      windowsSandboxTrustRoots: z
        .record(z.string(), z.string().min(1).max(16_384))
        .refine((value) => Object.keys(value).length <= 50, {
          message: "windowsSandboxTrustRoots cannot contain more than 50 keys.",
        })
        .prefault({}),
    })
    .prefault({}),
  provider: z
    .object({
      default: z.string().min(1).max(256).prefault("deepseek"),
      embedding: z.string().min(1).max(256).optional(),
    })
    .prefault({}),
  models: z
    .object({
      default: z.string().min(1).max(1024).prefault("deepseek-flash"),
      fast: z.string().min(1).max(1024).prefault("deepseek-flash"),
      planner: z.string().min(1).max(1024).prefault("deepseek-v4-pro"),
      coder: z.string().min(1).max(1024).prefault("deepseek-v4-pro"),
      reviewer: z.string().min(1).max(1024).prefault("deepseek-v4-pro"),
      summarizer: z.string().min(1).max(1024).prefault("deepseek-flash"),
      embedding: z.string().min(1).max(1024).prefault("text-embedding-3-small"),
    })
    .prefault({}),
  providers: ProvidersSchema.prefault({}),
  permissions: z
    .object({
      mode: z.enum(["strict", "normal", "auto", "plan"]).prefault("normal"),
      allowRead: z.boolean().prefault(true),
      requireApprovalForWrite: z.boolean().prefault(true),
      requireApprovalForBash: z.boolean().prefault(true),
      blockDangerousCommands: z.boolean().prefault(true),
      protectSecrets: z.boolean().prefault(true),
      protectedPaths: z
        .array(z.string().min(1).max(4096))
        .max(1000)
        .prefault([
          ".env",
          ".env.*",
          ".git/**",
          ".cobun/**",
          ".orbit/**",
          ".npmrc",
          ".pypirc",
          ".netrc",
          "id_rsa",
          "id_ed25519",
          ".ssh/**",
          ".gnupg/**",
          ".aws/**",
          ".azure/**",
          ".config/gcloud/**",
          ".kube/**",
          "**/*.{key,pem,p12,pfx}",
          "**/*secret*",
          "**/*token*",
          "**/*credential*",
        ]),
    })
    .prefault({}),
  context: z
    .object({
      maxFilesToIndex: z.number().int().min(1).max(MAX_INDEXED_FILES).prefault(5000),
      maxFileSizeKb: z.number().int().min(1).max(102_400).prefault(512),
      autoCodebaseRetrieval: z.boolean().prefault(true),
      ignore: z
        .array(z.string().min(1).max(4096))
        .max(2000)
        .prefault([
          "node_modules/**",
          "dist/**",
          "build/**",
          ".git/**",
          "coverage/**",
          ".next/**",
          ".turbo/**",
          "**/AppData/**",
          "**/Local Settings/**",
          "**/Downloads/**",
          "**/Documents/**",
          "**/Pictures/**",
          "**/Music/**",
          "**/Videos/**",
          "**/.npm/**",
          "**/.cargo/**",
          "**/.gradle/**",
          "**/.rustup/**",
          "**/.cobun/**",
          "**/.orbit/**",
        ]),
      autoCompact: z.boolean().prefault(true),
      compactThreshold: z.number().finite().min(0.1).max(1).prefault(0.75),
      autoRepair: z.boolean().prefault(false),
      maxRepairAttempts: z.number().int().min(0).max(10).prefault(3),
      testCommands: z.array(z.string().max(20_000)).max(100).prefault([]),
    })
    .prefault({}),
  agent: z
    .object({
      maxIterations: z
        .number()
        .int()
        .min(1)
        .max(MAX_AGENT_MAX_ITERATIONS)
        .prefault(DEFAULT_AGENT_MAX_ITERATIONS),
      fastMaxOutputTokens: z
        .number()
        .int()
        .min(256)
        .max(384000)
        .prefault(32768),
      maxOutputTokens: z.number().int().min(256).max(384000).prefault(16384),
      teamPreset: z.enum(["fast", "balanced", "thorough"]).prefault("balanced"),
      maxReviewAttempts: z.number().int().min(1).max(10).prefault(3),
      maxReviewConcurrency: z.number().int().min(1).max(8).prefault(2),
    })
    .prefault({}),
  agents: AgentProfileSettingsSchema,
  externalAgents: ExternalAgentsSchema.prefault({}),
  autocomplete: z
    .object({
      enabled: z.boolean().prefault(true),
      provider: z.string().min(1).max(256).prefault("ollama"),
      model: z.string().min(1).max(1024).prefault("qwen2.5-coder:1.5b"),
      debounceMs: z.number().int().min(0).max(10_000).prefault(150),
      speculative: z
        .object({
          enabled: z.boolean().prefault(false),
          provider: z.string().min(1).max(256).prefault("ollama"),
          model: z.string().min(1).max(1024).prefault("qwen2.5-coder:0.5b"),
          timeoutMs: z.number().int().min(0).max(10_000).prefault(150),
        })
        .optional(),
    })
    .prefault({}),
  tui: z
    .object({
      mouse: z.boolean().prefault(true),
      scrollSpeed: z.number().int().min(1).max(100).prefault(50),
      color: z.enum(["auto", "always", "never"]).prefault("auto"),
      theme: z.enum(["morandi", "high-contrast", "plain"]).prefault("morandi"),
      keymap: z.enum(["standard", "vim"]).prefault("standard"),
      accessibility: z.enum(["standard", "screen-reader"]).prefault("standard"),
    })
    .prefault({}),
  tools: z
    .object({
      bash: z
        .object({
          enabled: z.boolean().prefault(true),
          timeoutMs: z.number().int().min(1000).max(600_000).prefault(120000),
          sandbox: z.enum(["off", "auto", "required"]).prefault("auto"),
          network: z.enum(["inherit", "deny", "allow"]).prefault("inherit"),
        })
        .prefault({}),
      backgroundTasks: z
        .object({
          maxConcurrentTasks: z.number().int().min(1).max(32).prefault(8),
          maxRetainedTasks: z.number().int().min(1).max(256).prefault(64),
          maxOutputBytes: z
            .number()
            .int()
            .min(16 * 1024)
            .max(16 * 1024 * 1024)
            .prefault(1024 * 1024),
          terminateGraceMs: z
            .number()
            .int()
            .min(100)
            .max(30_000)
            .prefault(2_000),
          awaitOnCompletion: z.boolean().prefault(true),
          completionWaitMs: z
            .number()
            .int()
            .min(1_000)
            .max(30_000)
            .prefault(30_000),
        })
        .refine((value) => value.maxRetainedTasks >= value.maxConcurrentTasks, {
          message: "maxRetainedTasks must be greater than or equal to maxConcurrentTasks.",
          path: ["maxRetainedTasks"],
        })
        .prefault({}),
      webSearch: z
        .object({
          enabled: z.boolean().prefault(true),
          provider: WebSearchProviderSchema.prefault("auto"),
          taskProvider: WebSearchProviderSchema.optional(),
          // Task may opt in to sending a query to these backends, in order, after a pinned backend fails.
          fallbackProviders: z.array(z.enum(["searxng", "tavily", "bing", "duckduckgo"]))
            .max(4)
            .optional(),
          // Explicit opt-in: direct fetching and automatic search remain free of DeepSeek tool charges.
          fetchProvider: z.enum(["direct", "deepseek"]).optional(),
          deepseekApiKeyEnv: EnvironmentVariableNameSchema.optional(),
          searxngUrls: z.array(z.string().url().max(4096)).max(20).prefault([]),
          tavilyApiKeyEnv: EnvironmentVariableNameSchema.prefault("TAVILY_API_KEY"),
          tavilyBaseUrl: z
            .string()
            .url()
            .max(4096)
            .prefault("https://api.tavily.com/search"),
          timeoutMs: z.number().int().min(1000).max(30000).prefault(8000),
          maxResults: z.number().int().min(1).max(20).prefault(8),
        })
        .prefault({}),
      mcp: z
        .object({
          enabled: z.boolean().prefault(false),
        })
        .prefault({}),
    })
    .prefault({}),
  skills: z
    .object({
      enabled: z.boolean().prefault(true),
      directories: z
        .array(z.string().min(1).max(4096))
        .max(50)
        .prefault([
          ".cobun/skills",
          ".agents/skills",
          ".claude/skills",
          "~/.claude/skills",
          "~/.cobun/skills",
        ]),
      activation: z.enum(["explicit", "auto"]).prefault("auto"),
      maxActive: z.number().int().min(0).max(8).prefault(3),
      disabled: z
        .array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/))
        .max(200)
        .prefault([]),
      maxSkillBytes: z.number().int().min(512).max(200000).prefault(32768),
      maxAutoSkillBytes: z.number().int().min(512).max(200000).prefault(8000),
    })
    .prefault({}),
  mcpServers: McpServersSchema.prefault({}),
  managedPolicy: z
    .object({
      allowedProviders: z
        .array(z.string().min(1).max(1024))
        .max(1000)
        .optional(),
      allowedModels: z.array(z.string().min(1).max(1024)).max(1000).optional(),
      minimumPermissionMode: z
        .enum(["auto", "normal", "strict", "plan"])
        .optional(),
      requireWriteApproval: z.boolean().prefault(false),
      requireBashApproval: z.boolean().prefault(false),
      disableWebSearch: z.boolean().prefault(false),
      disableMcp: z.boolean().prefault(false),
      disableExternalAgents: z.boolean().prefault(false),
      disableExtensionHooks: z.boolean().prefault(false),
      disableExtensionTools: z.boolean().prefault(false),
      allowedExtensions: z
        .array(z.string().regex(/^[a-z0-9][a-z0-9._-]{1,127}$/))
        .max(500)
        .optional(),
      extensionTrustRoots: z
        .record(z.string(), z.string().min(1).max(16_384))
        .refine((value) => Object.keys(value).length <= 50, {
          message: "extensionTrustRoots cannot contain more than 50 keys.",
        })
        .optional(),
      requireSignedAcpRegistry: z.boolean().prefault(false),
      acpRegistryTrustRoots: z
        .record(z.string(), z.string().min(1).max(16_384))
        .refine((value) => Object.keys(value).length <= 50, {
          message: "acpRegistryTrustRoots cannot contain more than 50 keys.",
        })
        .optional(),
      windowsSandboxTrustRoots: z
        .record(z.string(), z.string().min(1).max(16_384))
        .refine((value) => Object.keys(value).length <= 50, {
          message: "windowsSandboxTrustRoots cannot contain more than 50 keys.",
        })
        .optional(),
      maxBudgetUsd: z.number().finite().positive().max(1_000_000).optional(),
      protectedPaths: z.array(z.string().min(1).max(4096)).max(1000).optional(),
      maxIterations: z
        .number()
        .int()
        .positive()
        .max(MAX_AGENT_MAX_ITERATIONS)
        .optional(),
    })
    .optional(),
  hooks: z
    .object({
      /** @deprecated Use lifecycle.preToolUse with a write-tool matcher. */
      preEdit: z.string().max(20_000).optional(),
      /** @deprecated Use lifecycle.postToolUse with a write-tool matcher. */
      postEdit: z.string().max(20_000).optional(),
      lifecycle: LifecycleHooksSchema.optional(),
    })
    .strict()
    .prefault({}),
  pricing: PricingTableSchema.prefault({}),
  budgetLimit: z.number().finite().nonnegative().prefault(10.0),
  session: z
    .object({
      store: z.enum(["sqlite", "jsonl"]).prefault("jsonl"),
      path: z.string().min(1).max(4096).prefault(".cobun/sessions"),
    })
    .prefault({}),
});

export type CoBunConfig = z.infer<typeof ConfigSchema>;
/** Resolve the search backend for the current workspace and shell. */
export function resolveWebSearchProvider(
  config: CoBunConfig | undefined,
  mode: "chat" | "task",
): z.infer<typeof WebSearchProviderSchema> {
  const override = WebSearchProviderSchema.safeParse(process.env.COBUN_WEB_SEARCH_PROVIDER);
  if (override.success) return override.data;
  const search = config?.tools.webSearch;
  if (mode === "task") return search?.taskProvider ?? search?.provider ?? "auto";
  if (search?.provider && search.provider !== "auto") return search.provider;
  return search?.taskProvider ?? search?.provider ?? "auto";
}

export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;
export type ProviderType = ProviderConfig["type"];
