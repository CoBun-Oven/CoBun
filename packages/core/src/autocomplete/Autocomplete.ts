import {
  OpenAIProvider,
  OpenAICompatibleProvider,
  OllamaProvider,
  type ModelProvider,
} from "@cobun-oven/model-providers";
import type { CoBunConfig } from "@cobun-oven/config";

function isOfficialDeepSeekUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "api.deepseek.com";
  } catch {
    return false;
  }
}

function getAutocompleteProvider(
  providerId: string,
  config: CoBunConfig,
): ModelProvider {
  const providerConfig = config.providers?.[providerId];
  if (!providerConfig) {
    if (providerId === "ollama") {
      return new OllamaProvider();
    }
    return new OpenAICompatibleProvider(
      process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || "no-key",
    );
  }

  const apiKey = providerConfig.apiKey
    || (providerConfig.apiKeyEnv
      ? process.env[providerConfig.apiKeyEnv]
      : undefined);
  const baseUrl = providerConfig.baseUrl;
  const providerOptions = {
    id: providerId,
    apiKeyEnv: providerConfig.apiKeyEnv,
    apiKeyHeader: providerConfig.apiKeyHeader,
    apiKeyPrefix: providerConfig.apiKeyPrefix,
    headers: providerConfig.headers,
    requestTimeoutMs: providerConfig.requestTimeoutMs,
    streamTimeoutMs: providerConfig.streamTimeoutMs,
    maxRetries: providerConfig.maxRetries,
    disablePreheat: providerConfig.disablePreheat,
    extraBody: providerConfig.extraBody,
    capabilities: providerConfig.capabilities,
    modelCapabilities: providerConfig.modelCapabilities,
  };

  switch (providerConfig.type) {
    case "openai":
      return new OpenAIProvider(apiKey, baseUrl, providerOptions);
    case "ollama":
      return new OllamaProvider(baseUrl);
    case "openai-compatible":
    case "anthropic-compatible":
    default:
      return new OpenAICompatibleProvider(apiKey, baseUrl, providerOptions);
  }
}

function safeDecodeURI(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

function getPathCommentHeader(windowId: string, cwd: string): string {
  if (!windowId || windowId === "default") {
    return "";
  }

  let filePath = windowId;
  if (filePath.startsWith("file:///")) {
    const afterScheme = safeDecodeURI(filePath.substring(8));
    if (/^[a-zA-Z]:/.test(afterScheme)) {
      filePath = afterScheme;
    } else {
      filePath = safeDecodeURI(filePath.substring(7));
    }
  } else if (filePath.startsWith("file://")) {
    filePath = safeDecodeURI(filePath.substring(7));
  }

  filePath = filePath.replace(/\\/g, "/");
  const normalizedCwd = cwd.replace(/\\/g, "/");

  let displayPath: string;
  if (filePath.toLowerCase().startsWith(normalizedCwd.toLowerCase() + "/")) {
    displayPath = filePath.substring(normalizedCwd.length + 1);
  } else {
    const parts = filePath.split("/");
    displayPath = parts.slice(-2).join("/");
  }

  const ext = displayPath.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "py":
    case "yaml":
    case "yml":
    case "sh":
    case "rb":
    case "pl":
      return `# Path: ${displayPath}\n`;
    case "html":
    case "xml":
    case "vue":
      return `<!-- Path: ${displayPath} -->\n`;
    case "css":
    case "scss":
    case "less":
      return `/* Path: ${displayPath} */\n`;
    default:
      return `// Path: ${displayPath}\n`;
  }
}

export class AutocompleteEngine {
  private activeRequests = new Map<string, AbortController>();
  private providerCache = new WeakMap<
    CoBunConfig,
    Map<string, ModelProvider>
  >();

  constructor(private cwd: string = process.cwd()) {}

  private getCachedProvider(
    providerId: string,
    config: CoBunConfig,
  ): ModelProvider {
    let providers = this.providerCache.get(config);
    if (!providers) {
      providers = new Map<string, ModelProvider>();
      this.providerCache.set(config, providers);
    }
    const key = providerId;
    if (!providers.has(key)) {
      providers.set(key, getAutocompleteProvider(providerId, config));
    }
    return providers.get(key)!;
  }

  /**
   * Generates local FIM code autocomplete suggestions.
   */
  public async autocomplete(
    prefix: string,
    suffix: string,
    config: CoBunConfig,
    windowId = "default",
    abortSignal?: AbortSignal,
  ): Promise<string> {
    if (!config.autocomplete?.enabled || abortSignal?.aborted) return "";

    this.cancel(windowId);
    const controller = new AbortController();
    this.activeRequests.set(windowId, controller);
    const signal = abortSignal
      ? AbortSignal.any([controller.signal, abortSignal])
      : controller.signal;
    const debounceMs = config.autocomplete.debounceMs ?? 150;

    return new Promise<string>((resolve) => {
      const finish = (completion: string) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (this.activeRequests.get(windowId) === controller) this.activeRequests.delete(windowId);
        resolve(signal.aborted ? "" : completion);
        controller.abort();
      };
      const onAbort = () => finish("");
      const timer = setTimeout(async () => {
        const providerId = config.autocomplete.provider || "ollama";
        const modelName = config.autocomplete.model || "qwen2.5-coder:1.5b";

        try {
          const header = getPathCommentHeader(windowId, this.cwd);
          const enhancedPrefix = header ? header + prefix : prefix;
          const complete = async (id: string, model: string, maxTokens: number) => {
            const provider = this.getCachedProvider(id, config);
            if (!provider.complete) return "";
            const officialDeepSeek = id === "deepseek-openai"
              || isOfficialDeepSeekUrl(config.providers?.[id]?.baseUrl);
            const { prompt, stop } = formatCompletionPrompt(model, enhancedPrefix, suffix);
            return provider.complete(officialDeepSeek ? enhancedPrefix : prompt, {
              model,
              maxTokens,
              stop,
              abortSignal: signal,
              ...(officialDeepSeek ? { suffix } : {}),
            });
          };

          const cloud = complete(providerId, modelName, 64).catch(() => "");
          const speculative = config.autocomplete.speculative;
          if (!speculative?.enabled) {
            finish(await cloud);
            return;
          }

          const local = complete(
            speculative.provider || "ollama",
            speculative.model || "qwen2.5-coder:0.5b",
            32,
          ).catch(() => "");
          const preferred = await waitForPreferredCompletion(
            cloud,
            speculative.timeoutMs ?? 150,
            signal,
          );
          if (preferred || signal.aborted) {
            finish(preferred);
            return;
          }
          finish(await Promise.any([cloud, local].map(requireCompletion)).catch(() => ""));
        } catch {
          finish("");
        }
      }, debounceMs);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Cancel only the active completion for this document or editor window. */
  public cancel(windowId: string): void {
    this.activeRequests.get(windowId)?.abort();
  }

  /** Cancel outstanding completions and release timers held by the engine. */
  public dispose(): void {
    for (const controller of this.activeRequests.values()) controller.abort();
    this.activeRequests.clear();
    this.providerCache = new WeakMap();
  }
}

function formatCompletionPrompt(
  model: string,
  prefix: string,
  suffix: string,
): { prompt: string; stop: string[] } {
  const name = model.toLowerCase();
  if (name.includes("deepseek")) {
    const [begin, hole, end] = ["<｜fim begin｜>", "<｜fim hole｜>", "<｜fim end｜>"];
    return { prompt: begin + prefix + hole + suffix + end, stop: [begin, hole, end, "\n\n"] };
  }
  const [begin, middle, end, pad] = name.includes("qwen")
    ? ["<|fim_prefix|>", "<|fim_suffix|>", "<|fim_middle|>", "<|fim_pad|>"]
    : ["<fim_prefix>", "<fim_suffix>", "<fim_middle>", "<fim_pad>"];
  return {
    prompt: begin + prefix + middle + suffix + end,
    stop: [begin, middle, end, pad, "<file_sep>", "\n\n"],
  };
}

async function waitForPreferredCompletion(
  completion: Promise<string>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string> {
  return new Promise<string>((resolve) => {
    const finish = (value: string) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => finish("");
    const timer = setTimeout(onAbort, timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    void completion.then((value) => finish(value.trim() ? value : ""));
    if (signal.aborted) onAbort();
  });
}

async function requireCompletion(completion: Promise<string>): Promise<string> {
  const value = await completion;
  if (!value.trim()) throw new Error("No completion");
  return value;
}
