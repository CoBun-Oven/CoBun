import { createHash } from "node:crypto";
import {
  OpenAIProvider,
  isOfficialDeepSeekApi,
  OllamaProvider,
  type ModelProvider,
  type RuntimeProfile,
  providerRuntimeOptions,
  profileCredential,
} from "@cobun-oven/model-providers";

interface EmbeddingProviderConfig extends RuntimeProfile {
  type?: string;
  baseUrl?: string;
}

interface EmbeddingConfig {
  provider?: { default?: string; embedding?: string };
  models?: { embedding?: string };
  providers?: Record<string, EmbeddingProviderConfig | undefined>;
}

export interface EmbeddingProfile {
  provider: ModelProvider;
  model: string;
  space: string;
}

function profile(
  id: string,
  type: string,
  baseUrl: string,
  model: string,
  provider: ModelProvider,
): EmbeddingProfile | null {
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl);
  } catch {
    return null;
  }
  const path = endpoint.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
  // Cache identity excludes query strings, headers, and credentials.
  const space = createHash("sha256")
    .update(JSON.stringify([id, type, endpoint.origin, path, model]))
    .digest("hex");
  return { provider, model, space };
}

function findConfiguredOpenAIEmbeddingProvider(
  config: EmbeddingConfig,
  model: string,
): EmbeddingProfile | null {
  const candidates = Object.entries(config.providers || {}).sort(
    ([leftId], [rightId]) => embeddingProviderRank(rightId) - embeddingProviderRank(leftId),
  );
  for (const [id, provider] of candidates) {
    if (
      !provider
      || (provider.type !== "openai" && provider.type !== "openai-compatible")
    ) {
      continue;
    }
    const resolved = createEmbeddingProfile(id, provider, model);
    if (resolved) return resolved;
  }
  return null;
}

function embeddingProviderRank(id: string): number {
  if (/embed/i.test(id)) return 3;
  if (id === "openai") return 2;
  return 1;
}

function createEmbeddingProfile(
  id: string,
  provider: EmbeddingProviderConfig,
  model: string,
): EmbeddingProfile | null {
  const baseUrl = provider.baseUrl;
  if (provider.type === "ollama") {
    return profile(
      id,
      "ollama",
      baseUrl ?? "http://localhost:11434",
      model,
      new OllamaProvider(baseUrl, providerRuntimeOptions(id, provider)),
    );
  }
  if (provider.type !== "openai" && provider.type !== "openai-compatible") {
    return null;
  }
  if (
    (provider.type === "openai-compatible" && !baseUrl)
    || (baseUrl && isOfficialDeepSeekApi(baseUrl))
  ) {
    return null;
  }
  try {
    if (!profileCredential(provider)) return null;
  } catch {
    // An unavailable secret store should leave lexical retrieval usable.
    return null;
  }
  return profile(
    id,
    provider.type,
    baseUrl ?? "https://api.openai.com/v1",
    model,
    new OpenAIProvider(undefined, baseUrl, {
      ...providerRuntimeOptions(id, provider),
      disablePreheat: true,
    }),
  );
}

/**
 * Resolves an embedding-capable provider without probing unsupported APIs.
 *
 * The official DeepSeek API exposes chat/FIM endpoints but no embeddings
 * endpoint. When DeepSeek is the active chat provider, use a separately
 * configured OpenAI provider with a resolved key or fall back to lexical BM25.
 */
export function resolveEmbeddingProfile(
  config: EmbeddingConfig,
): EmbeddingProfile | null {
  const model = config.models?.embedding || "text-embedding-3-small";
  const embeddingProviderId = config.provider?.embedding;
  if (embeddingProviderId) {
    const embeddingProvider = config.providers?.[embeddingProviderId];
    return embeddingProvider
      ? createEmbeddingProfile(embeddingProviderId, embeddingProvider, model)
      : null;
  }

  const providerId = config.provider?.default || "deepseek-openai";
  const providerConfig = config.providers?.[providerId];

  if (!providerConfig) {
    return findConfiguredOpenAIEmbeddingProvider(config, model);
  }

  return (
    createEmbeddingProfile(providerId, providerConfig, model)
      ?? findConfiguredOpenAIEmbeddingProvider(config, model)
  );
}

/** Resolve only the provider for callers that do not compare cached vectors. */
export function getEmbeddingProvider(config: EmbeddingConfig): ModelProvider | null {
  return resolveEmbeddingProfile(config)?.provider ?? null;
}
