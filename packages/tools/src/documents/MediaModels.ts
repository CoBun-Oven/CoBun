export { mediaModelKind } from "@cobun-oven/config";
import {
  configuredModelIds,
  mediaModelKind,
  HEARTH_BASE_URL,
  HEARTH_CREDENTIAL_SLOT,
  validateManagedRuntimeChange,
  type CoBunConfig,
  type ProviderProfilesSnapshot,
  type ProviderConfig,
} from "@cobun-oven/config";
import {
  AI_STUDIO_BASE,
  AI_STUDIO_OPENAI_BASE,
  redactSecrets,
  vertexOpenAIBase,
} from "@cobun-oven/shared";
import { localMediaBase } from "./MediaTransport.js";
import type { MediaService } from "./MediaGeneration.js";

/** Only supplied on an individual turn, never written into global configuration. */
export type MediaRuntime = CoBunConfig & {
  sessionModels?: Pick<ProviderProfilesSnapshot, "imageModel" | "videoModel">;
};

type Kind = "image" | "video";
type Route = Pick<MediaService, "provider" | "base"> & {
  region?: string;
  image?: string[];
  video?: string[];
};

/** Resolve the provider's own endpoint. No account key is read during catalog construction. */
function route(url: string, kind: Kind): Route | undefined {
  const base = url.replace(/\/+$/, "");
  const vertex = vertexOpenAIBase(base);
  if (vertex) {
    // Vertex publishes Gemini Image globally and Veo in us-central1. Keep the same project.
    const project = new URL(vertex).pathname.split("/")[3];
    const region = kind === "image" ? "global" : "us-central1";
    const host = region === "global"
      ? "aiplatform.googleapis.com"
      : "us-central1-aiplatform.googleapis.com";
    return {
      provider: "vertex",
      region,
      base: "https://" + host + "/v1/projects/" + project + "/locations/" + region,
      image: ["gemini-3.1-flash-image", "gemini-3.1-flash-lite-image"],
      video: ["veo-3.1-fast-generate-001", "veo-3.1-generate-001"],
    };
  }
  if (base === HEARTH_BASE_URL)
    return {
      provider: "openai-compatible",
      base,
      image: ["hearth-image"],
      video: ["hearth-video"],
    };
  if (base === "https://api.openai.com/v1")
    return { provider: "openai", base, image: ["gpt-image-2"] };
  if (base === "https://openrouter.ai/api/v1") return { provider: "openrouter", base };
  if (base === "https://api.x.ai/v1")
    return {
      provider: "xai",
      base,
      image: ["grok-imagine-image-2.0"],
      video: ["grok-imagine-video-1.5"],
    };
  if (base === AI_STUDIO_BASE || base === AI_STUDIO_OPENAI_BASE)
    return {
      provider: "gemini",
      base: AI_STUDIO_BASE,
      image: ["gemini-nano-banana-3"],
      video: ["gemini-omni-1.2-flash"],
    };
  const parsed = URL.parse(base);
  if (
    !parsed || parsed.username || parsed.password || parsed.hash || parsed.search
    || (parsed.protocol !== "https:" && !localMediaBase.test(base))
    || /(?:^|\.)(?:googleapis\.com|openai\.com)$/.test(parsed.hostname)
  ) return;
  return { provider: "openai-compatible", base };
}

function supportsOutput(active: ProviderConfig, model: string, kind: Kind) {
  // Hearth exposes native generation as a tool on chat models. Its account-scoped
  // list is authoritative even for a text-only output_modalities declaration.
  if (active.baseUrl?.replace(/\/+$/, "") === HEARTH_BASE_URL && active.hearthMedia)
    return active.hearthMedia[kind].some(id => id === model);
  const info = active.modelCapabilities?.[model];
  const outputs = info?.outputModalities;
  if (outputs?.length) return outputs.some(output => output.toLowerCase() === kind);
  if (info?.kind && info.kind !== "unknown") return info.kind === kind;
  const defaults = active.capabilities?.outputModalities;
  if (defaults?.length) return defaults.some(output => output.toLowerCase() === kind);
  return mediaModelKind(model) === kind;
}

function allowed(config: CoBunConfig, provider: string, model: string) {
  return /^[\w-][\w./:-]{0,127}$/.test(model) && redactSecrets(model) === model
    && !config.providers[provider].hiddenModels?.includes(model)
    && !validateManagedRuntimeChange(config, { provider, model });
}

function matchesAccount(active: ProviderConfig, profile: ProviderConfig) {
  return !!profile.baseUrl && !profile.oauth && !active.oauth && !!profile.apiKeyEnv
    && active.baseUrl === profile.baseUrl && active.apiKeyEnv === profile.apiKeyEnv
    && active.type === profile.type && ["openai", "openai-compatible"].includes(profile.type)
    && (profile.apiKeyEnv !== HEARTH_CREDENTIAL_SLOT || profile.baseUrl === HEARTH_BASE_URL);
}

/** Produce only permitted pairs from saved accounts still bound to the same endpoint. */
export function mediaModelOptions(config: CoBunConfig, snapshot: ProviderProfilesSnapshot) {
  const options: Record<Kind, { provider: string; model: string; region?: string }[]> = {
    image: [],
    video: [],
  };
  for (const { id: provider, config: profile } of snapshot.profiles) {
    const active = config.providers[provider];
    if (!active || !matchesAccount(active, profile)) continue;
    const models = configuredModelIds(active);
    for (const kind of ["image", "video"] as const) {
      const target = route(profile.baseUrl!, kind);
      if (!target) continue;
      if (target.provider === "openai" && kind === "video") continue;
      // A discovered AI Studio catalog takes precedence over legacy manual defaults.
      const candidates = new Set(
        target.base === HEARTH_BASE_URL && active.hearthMedia
          ? active.hearthMedia[kind]
          : provider === "google-ai-studio" && target.provider === "gemini"
          ? []
          : target[kind],
      );
      for (const model of models) candidates.add(model);
      for (const model of candidates) {
        if (target.provider === "vertex" && !/^[\w.-]+$/.test(model)) continue;
        if (!supportsOutput(active, model, kind) || !allowed(config, provider, model)) continue;
        options[kind].push({
          provider,
          model,
          ...(target.region ? { region: target.region } : {}),
        });
      }
    }
  }
  return options;
}

/** Resolve each output independently, before submission. A failed submission never changes accounts. */
export function selectedMediaService(
  kind: Kind,
  config: MediaRuntime,
  snapshot: ProviderProfilesSnapshot,
) {
  const providerId = config.provider.default;
  const model = config.models.default;
  const current = config.providers[providerId];
  const key = kind === "image" ? "imageModel" : "videoModel";
  const override = config.sessionModels?.[key];
  const saved = override ?? snapshot[key];
  let choice: { provider: string; model: string } | undefined;
  if (
    !override && current?.baseUrl && !current.oauth
    && ["openai", "openai-compatible"].includes(current.type)
    && supportsOutput(current, model, kind) && allowed(config, providerId, model)
  ) {
    const profile = snapshot.profiles.find(item => item.id === providerId);
    const target = route(current.baseUrl, kind);
    if (
      target && !(target.provider === "openai" && kind === "video")
      && (target.provider !== "vertex" || /^[\w.-]+$/.test(model))
      && (profile
        ? matchesAccount(current, profile.config)
        : current.apiKeyEnv !== HEARTH_CREDENTIAL_SLOT)
      && current.apiKey?.trim()
    ) {
      choice = { provider: providerId, model };
    }
  }
  if (
    !choice && saved
    && mediaModelOptions(config, snapshot)[kind].some(item =>
      item.provider === saved.provider && item.model === saved.model
    )
  ) choice = saved;
  if (!choice) return;
  const active = config.providers[choice.provider];
  const endpoint = active.baseUrl!;
  const slot = active.apiKeyEnv;
  const credential = active.apiKey;
  const accountType = active.type;
  const { provider, base } = route(endpoint, kind)!;
  return {
    config: { provider, base, model: choice.model },
    // An approval belongs to one account and one model, even if the account
    // is edited or its capabilities change while the prompt is visible.
    key: () =>
      config.providers[choice.provider] === active
        && active.baseUrl === endpoint && active.apiKeyEnv === slot && !active.oauth
        && active.type === accountType && active.apiKey === credential
        && allowed(config, choice.provider, choice.model)
        && supportsOutput(active, choice.model, kind)
        ? credential
        : undefined,
  };
}
