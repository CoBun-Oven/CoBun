import type { CoBunConfig, ProviderConfig } from "../schema.js";
import { parseCoBunLanguage } from "../language.js";
import { isRecord } from "./ConfigMerge.js";

/** Apply non-secret host preferences to a load-owned draft. CLI fields win in the following layer. */
export function applyEnvironment(
  nextConfig: CoBunConfig,
  env: NodeJS.ProcessEnv,
  overrides: unknown,
): void {
  const language = parseCoBunLanguage(env.COBUN_LANGUAGE || env.COBUN_LANG);
  if (language) {
    nextConfig.language = language;
  }

  for (
    const [id, url] of [
      ["deepseek", env.DEEPSEEK_BASE_URL],
      ["deepseek-openai", env.DEEPSEEK_BASE_URL],
      ["openai", env.OPENAI_BASE_URL],
      ["anthropic", env.ANTHROPIC_BASE_URL],
      ["ollama", env.OLLAMA_BASE_URL],
    ] as const
  ) {
    if (url && nextConfig.providers[id]) nextConfig.providers[id].baseUrl = url;
  }
  const selected = isRecord(overrides) && isRecord(overrides.provider)
    ? overrides.provider.default
    : undefined;
  const id = typeof selected === "string" ? selected : nextConfig.provider.default;
  const models: Record<string, string | undefined> = {
    deepseek: env.DEEPSEEK_MODEL,
    "deepseek-openai": env.DEEPSEEK_MODEL,
    "deepseek-anthropic": env.DEEPSEEK_MODEL,
    openai: env.OPENAI_MODEL,
    anthropic: env.ANTHROPIC_MODEL,
    ollama: env.OLLAMA_MODEL,
  };
  const model = Object.hasOwn(models, id) ? models[id] : undefined;
  if (model) nextConfig.models.default = model;
  const defaultProviderConfig = Object.hasOwn(nextConfig.providers, id)
    ? nextConfig.providers[id]
    : undefined;
  if (defaultProviderConfig) applyGatewayEnvironment(defaultProviderConfig, env);
  const maxIterations = Number(
    env.COBUN_AGENT_MAX_ITERATIONS || env.COBUN_MAX_ITERATIONS,
  );
  if (Number.isFinite(maxIterations) && maxIterations > 0) {
    nextConfig.agent = {
      ...(nextConfig.agent || {}),
      maxIterations,
    };
  }

  const webSearch = nextConfig.tools?.webSearch;
  if (webSearch) {
    if (env.COBUN_WEB_SEARCH_ENABLED) {
      webSearch.enabled = env.COBUN_WEB_SEARCH_ENABLED.toLowerCase() !== "false"
        && env.COBUN_WEB_SEARCH_ENABLED !== "0";
    }
    const provider = env.COBUN_WEB_SEARCH_PROVIDER;
    if (
      provider === "auto"
      || provider === "searxng"
      || provider === "tavily"
      || provider === "bing"
      || provider === "duckduckgo"
      || provider === "deepseek"
    ) {
      webSearch.provider = provider;
    }
    const searxngUrls = env.COBUN_SEARXNG_URL || env.SEARXNG_URL;
    if (searxngUrls) {
      webSearch.searxngUrls = searxngUrls
        .split(",")
        .map((url) => url.trim())
        .filter(Boolean);
    }
    if (env.COBUN_TAVILY_API_URL) {
      webSearch.tavilyBaseUrl = env.COBUN_TAVILY_API_URL;
    }
    const timeoutMs = Number(env.COBUN_WEB_SEARCH_TIMEOUT_MS);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      webSearch.timeoutMs = timeoutMs;
    }
    const maxResults = Number(env.COBUN_WEB_SEARCH_MAX_RESULTS);
    if (Number.isFinite(maxResults) && maxResults > 0) {
      webSearch.maxResults = maxResults;
    }
  }

  if (nextConfig.skills) {
    if (env.COBUN_SKILLS_ENABLED) {
      nextConfig.skills.enabled = env.COBUN_SKILLS_ENABLED.toLowerCase() !== "false"
        && env.COBUN_SKILLS_ENABLED !== "0";
    }
    if (env.COBUN_SKILLS_DIRS || env.COBUN_SKILLS_DIR) {
      const raw = env.COBUN_SKILLS_DIRS || env.COBUN_SKILLS_DIR || "";
      nextConfig.skills.directories = raw
        .split(/[;,]/)
        .map((dir) => dir.trim())
        .filter(Boolean);
    }
    if (
      env.COBUN_SKILLS_ACTIVATION === "explicit"
      || env.COBUN_SKILLS_ACTIVATION === "auto"
    ) {
      nextConfig.skills.activation = env.COBUN_SKILLS_ACTIVATION;
    }
    const maxActive = Number(env.COBUN_SKILLS_MAX_ACTIVE);
    if (Number.isFinite(maxActive) && maxActive >= 0) {
      nextConfig.skills.maxActive = maxActive;
    }
    const maxSkillBytes = Number(env.COBUN_SKILLS_MAX_BYTES);
    if (Number.isFinite(maxSkillBytes) && maxSkillBytes > 0) {
      nextConfig.skills.maxSkillBytes = maxSkillBytes;
    }
    const maxAutoSkillBytes = Number(env.COBUN_SKILLS_MAX_AUTO_BYTES);
    if (Number.isFinite(maxAutoSkillBytes) && maxAutoSkillBytes > 0) {
      nextConfig.skills.maxAutoSkillBytes = maxAutoSkillBytes;
    }
  }
}

function applyGatewayEnvironment(
  defaultProviderConfig: ProviderConfig,
  env: NodeJS.ProcessEnv,
): void {
  if (env.COBUN_PROVIDER_MODELS) {
    defaultProviderConfig.models = env.COBUN_PROVIDER_MODELS.split(",")
      .map((model) => model.trim())
      .filter(Boolean);
  }
  if (env.COBUN_PROVIDER_API_KEY_HEADER) {
    defaultProviderConfig.apiKeyHeader = env.COBUN_PROVIDER_API_KEY_HEADER;
  }
  if (env.COBUN_PROVIDER_API_KEY_PREFIX !== undefined) {
    defaultProviderConfig.apiKeyPrefix = env.COBUN_PROVIDER_API_KEY_PREFIX;
  }
  const requestTimeoutMs = Number(env.COBUN_PROVIDER_REQUEST_TIMEOUT_MS);
  if (Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0) {
    defaultProviderConfig.requestTimeoutMs = requestTimeoutMs;
  }
  const streamTimeoutMs = Number(env.COBUN_PROVIDER_STREAM_TIMEOUT_MS);
  if (Number.isFinite(streamTimeoutMs) && streamTimeoutMs > 0) {
    defaultProviderConfig.streamTimeoutMs = streamTimeoutMs;
  }
  const totalTimeoutMs = Number(env.COBUN_PROVIDER_TOTAL_TIMEOUT_MS);
  if (Number.isFinite(totalTimeoutMs) && totalTimeoutMs > 0)
    defaultProviderConfig.totalTimeoutMs = totalTimeoutMs;
  const maxRetries = Number(env.COBUN_PROVIDER_MAX_RETRIES);
  if (Number.isFinite(maxRetries) && maxRetries >= 0) {
    defaultProviderConfig.maxRetries = maxRetries;
  }
}
