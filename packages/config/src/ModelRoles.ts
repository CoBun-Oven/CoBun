import type { CoBunConfig } from "./schema.js";
import { configuredModelIds } from "./credentials/ProviderProfiles.js";
import { DEFAULT_CONFIG } from "./defaults.js";

type ConfigLike = {
  providers?: Record<
    string,
    { modelCapabilities?: Record<string, { kind?: string } | undefined> } | undefined
  >;
};

/** Identify explicit media outputs, keeping ordinary vision input models in Chat. */
export function mediaModelKind(id: string): "image" | "video" | undefined {
  if (
    /(?:^|\/)(?:nano-banana|gpt-image|hearth-image|grok-imagine-image|gemini-.*(?:-image|-banana)|imagen-|seedream|wan[\w.-]*-t2i)[\w.-]*$/i
      .test(id)
  ) return "image";
  if (
    /(?:^|\/)(?:hearth-video|grok-imagine-video|veo-|gemini-omni-|seedance|sora-|wan[\w.-]*-t2v)[\w.-]*$/i
      .test(id)
  ) return "video";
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

/** Resolve against the current catalog at use time, preserving preferences across switches. */
export function roleModel(
  config: CoBunConfig,
  role: "fast" | "planner" | "coder" | "reviewer" | "summarizer",
) {
  const fallback = config.models.default;
  const id = config.provider.default;
  const provider = config.providers[id];
  const preferred = config.models[role];
  if (
    !preferred || preferred === fallback || fallback.endsWith(":free")
    || fallback === "openrouter/free"
  ) return fallback;
  const allowed = config.managedPolicy?.allowedModels;
  if (allowed?.length && !allowed.includes(preferred)) return fallback;
  if (!isChatModelCandidate(config, id, preferred)) return fallback;
  if (
    provider?.models?.length || provider?.manualModels?.length || provider?.hiddenModels?.length
  ) {
    return configuredModelIds(provider).includes(preferred) ? preferred : fallback;
  }
  // An unlisted gateway can deliberately be configured as a DeepSeek endpoint.
  return provider?.type !== "deepseek" && !fallback.startsWith("deepseek-")
      && preferred === DEFAULT_CONFIG.models[role]
    ? fallback
    : preferred;
}
