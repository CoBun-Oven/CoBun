import { mediaModelKind } from "@cobun-oven/tools";
import { configuredModelIds } from "@cobun-oven/config";
import {
  DEEPSEEK_FLASH,
  DEEPSEEK_V4_PRO,
  getDeepSeekV4ModelProfile,
  isOfficialDeepSeekApi,
  vertexOpenAIBase,
} from "@cobun-oven/model-providers";

type ProviderConfigLike = {
  type?: string;
  baseUrl?: string;
  models?: string[];
  modelSource?: "manual";
  manualModels?: string[];
  hiddenModels?: string[];
  modelCapabilities?: Record<string, { kind?: string } | undefined>;
};

type ConfigLike = {
  managedPolicy?: { allowedProviders?: string[]; allowedModels?: string[] };
  provider?: { default?: string };
  providers?: Record<string, ProviderConfigLike | undefined>;
};

const DEEPSEEK_MODELS = [DEEPSEEK_FLASH, DEEPSEEK_V4_PRO];

export const DEEPSEEK_LEGACY_ALIAS_DEPRECATION = "2026-07-24T15:59:00Z";

const DEEPSEEK_LEGACY_ALIAS_MIGRATIONS: Record<
  string,
  { model: string; thinking: "disabled" | "high" }
> = {
  "deepseek-chat": { model: "deepseek-flash", thinking: "disabled" },
  "deepseek-reasoner": { model: "deepseek-flash", thinking: "high" },
  "deepseek-v4-flash": { model: "deepseek-flash", thinking: "high" },
  "deepseek-v4-flash-vision-exp": { model: "deepseek-flash", thinking: "high" },
  "deepseek-v4-flash-0731": { model: "deepseek-flash", thinking: "high" },
};

const OPENAI_MODELS = ["gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano"];

const ANTHROPIC_MODELS = [
  "claude-fable-5",
  "claude-opus-4-8",
  "claude-sonnet-4-6",
  "claude-haiku-4-5",
];

const OLLAMA_MODELS = ["qwen2.5-coder:7b", "qwen2.5-coder:1.5b", "llama3"];

function uniqueModels(models: string[]): string[] {
  return Array.from(new Set(models.map((m) => m.trim()).filter(Boolean)));
}

export function isOfficialDeepSeekProvider(
  config: ConfigLike | undefined,
  providerId = config?.provider?.default,
): boolean {
  const provider = providerId ? config?.providers?.[providerId] : undefined;
  const normalizedId = providerId?.trim().toLowerCase();
  if (normalizedId === "deepseek" || normalizedId === "deepseek-openai") {
    return !provider?.baseUrl || isOfficialDeepSeekApi(provider.baseUrl);
  }
  return Boolean(provider?.baseUrl && isOfficialDeepSeekApi(provider.baseUrl));
}

/**
 * Keep DeepSeek's stable official model IDs independent of dated backend
 * builds such as DeepSeek-V4.1-Flash and DeepSeek-V4-Pro-0813.
 */
function normalizeOfficialDeepSeekModels(models: string[]): string[] {
  const available = new Set<string>();
  for (const model of models) {
    const profile = getDeepSeekV4ModelProfile(model);
    if (profile) available.add(profile.canonicalModel);
  }
  return DEEPSEEK_MODELS.filter((model) => available.has(model));
}

const NON_CHAT_MODEL_KINDS = new Set([
  "embedding",
  "image",
  "video",
  "audio",
  "search",
  "rerank",
]);

type NonChatModelKind = "embedding" | "image" | "video" | "audio" | "search" | "rerank";

/**
 * Apply narrow provider-catalog fallbacks when an OpenAI-compatible endpoint
 * returns only opaque IDs. These rules are intentionally provider-specific:
 * generic gateways keep unknown models available until metadata says otherwise.
 */
export function inferProviderCatalogKind(
  providerId: string | undefined,
  model: string,
): NonChatModelKind | undefined {
  if (providerId?.trim().toLowerCase() !== "tokendance") return undefined;

  const id = model.trim().toLowerCase();
  if (/(?:^|[-_.\/])(?:embedding|embed)(?:$|[-_.\/])/.test(id)) {
    return "embedding";
  }
  if (/(?:^|[-_.\/])rerank(?:$|[-_.\/])/.test(id)) return "rerank";
  if (
    /^(?:happyhorse|seedance|kling)(?:$|[-_.\/])/.test(id)
    || /(?:^|[-_.\/])(?:text-to-video|image-to-video)(?:$|[-_.\/])/.test(id)
  ) {
    return "video";
  }
  if (
    /(?:^|[-_.\/])(?:tts|speech|voiceclone|voice-design|voicedesign)(?:$|[-_.\/])/.test(
      id,
    )
  ) {
    return "audio";
  }
  if (
    /^(?:seedream)(?:$|[-_.\/])/.test(id)
    || /(?:^|[-_.\/])(?:text-to-image|image-generation)(?:$|[-_.\/])/.test(id)
  ) {
    return "image";
  }
  if (
    /^(?:bocha-web-search|web-search|web-reader|unifuncs-web-search|unifuncs-web-reader)(?:$|[-_.\/])/
      .test(
        id,
      )
  ) {
    return "search";
  }
  return undefined;
}

/** Keep unknown models available, but never route a known non-chat endpoint. */
export function isChatModelCandidate(
  config: ConfigLike | undefined,
  providerId: string | undefined,
  model: string,
): boolean {
  const kind = providerId
    ? config?.providers?.[providerId]?.modelCapabilities?.[model]?.kind
    : undefined;
  const resolvedKind = kind && kind !== "unknown"
    ? kind
    : inferProviderCatalogKind(providerId, model) ?? mediaModelKind(model);
  return isChatModelKind(resolvedKind);
}

/** Missing or unrecognized capability metadata does not rule out chat. */
export function isChatModelKind(kind?: string): boolean {
  return !kind || !NON_CHAT_MODEL_KINDS.has(kind);
}

export function getProviderModelCandidates(
  config: ConfigLike | undefined,
  providerId = config?.provider?.default,
): string[] {
  const policy = config?.managedPolicy;
  if (
    providerId && policy?.allowedProviders?.length && !policy.allowedProviders.includes(providerId)
  ) return [];
  const candidates = providerModels(config, providerId);
  const allowed = policy?.allowedModels;
  return allowed?.length ? candidates.filter(model => allowed.includes(model)) : candidates;
}

function providerModels(config: ConfigLike | undefined, providerId: string | undefined): string[] {
  const providerConfig = providerId
    ? config?.providers?.[providerId]
    : undefined;
  if (providerConfig?.models?.length || providerConfig?.manualModels?.length) {
    const configuredModels = configuredModelIds(providerConfig).filter((model) =>
      isChatModelCandidate(config, providerId, model)
    );
    if (
      providerConfig.modelSource === "manual" || providerConfig.manualModels?.length
      || providerConfig.hiddenModels?.length
    ) return configuredModels;
    if (isOfficialDeepSeekProvider(config, providerId)) {
      const officialModels = normalizeOfficialDeepSeekModels(configuredModels);
      return officialModels.length > 0 ? officialModels : DEEPSEEK_MODELS;
    }
    return configuredModels;
  }

  const providerType = providerConfig?.type;
  // Vertex's project /models lists managed models, not publisher Gemini chat models.
  if (
    (providerType === "openai-compatible" || providerType === "openai")
    && providerConfig?.baseUrl && vertexOpenAIBase(providerConfig.baseUrl)
  ) return ["gemini-4-neon", "gemini-4-hydrogen", "gemini-4-carbon"];
  if (providerType === "deepseek" || isOfficialDeepSeekProvider(config, providerId)) {
    return DEEPSEEK_MODELS;
  }
  if (providerType === "anthropic") {
    return ANTHROPIC_MODELS;
  }
  if (providerType === "openai") {
    return OPENAI_MODELS;
  }
  if (providerType === "ollama") {
    return OLLAMA_MODELS;
  }
  return [];
}

/** Compatible protocols identify a wire format, never a vendor's catalog. */
export function isCompatibleGateway(config: ConfigLike, id = config.provider?.default): boolean {
  const type = id && config.providers?.[id]?.type;
  return (type === "openai-compatible" || type === "anthropic-compatible")
    && !isOfficialDeepSeekProvider(config, id);
}

export function isDeprecatedDeepSeekAlias(model: string): boolean {
  return Object.prototype.hasOwnProperty.call(
    DEEPSEEK_LEGACY_ALIAS_MIGRATIONS,
    model.trim().toLowerCase(),
  );
}

export function getDeepSeekAliasReplacement(model: string): string | undefined {
  return getDeepSeekAliasMigration(model)?.model;
}

export function getDeepSeekAliasMigration(
  model: string,
): { model: string; thinking: "disabled" | "high" } | undefined {
  return DEEPSEEK_LEGACY_ALIAS_MIGRATIONS[model.trim().toLowerCase()];
}

export function describeDeprecatedDeepSeekAliases(models: string[]): string {
  const deprecated = uniqueModels(models).filter(isDeprecatedDeepSeekAlias);
  if (deprecated.length === 0) {
    return "No retired DeepSeek model names in configured model roles.";
  }

  const replacements = deprecated
    .map((model) => {
      const migration = getDeepSeekAliasMigration(model)!;
      return `${model} -> ${migration.model} (thinking ${migration.thinking})`;
    })
    .join(", ");
  return `Deprecated DeepSeek aliases configured: ${replacements}. Prefer deepseek-flash or deepseek-v4-pro for new configurations.`;
}

export function formatModelOptionLabel(model: string): string {
  const lower = model.toLowerCase();
  const migration = getDeepSeekAliasMigration(model);
  if (migration) {
    return `${model} (deprecated -> ${migration.model}; thinking ${migration.thinking})`;
  }
  const deepSeekProfile = getDeepSeekV4ModelProfile(model);
  if (deepSeekProfile && !deepSeekProfile.legacyAlias) {
    return deepSeekProfile.canonicalModel;
  }
  if (lower.includes("gpt-5.5") || lower.includes("gpt-5.4")) {
    return `${model} (OpenAI)`;
  }
  if (lower.includes("claude")) {
    return `${model} (Anthropic)`;
  }
  return model;
}
