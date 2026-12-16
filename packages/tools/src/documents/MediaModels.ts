import {
  configuredModelIds,
  HEARTH_BASE_URL,
  HEARTH_CREDENTIAL_SLOT,
  validateManagedRuntimeChange,
  type CoBunConfig,
  type ProviderProfilesSnapshot,
} from "@cobun-oven/config";
import { redactSecrets, vertexOpenAIBase } from "@cobun-oven/shared";
import { localMediaBase } from "./MediaTransport.js";
import type { MediaService } from "./MediaGeneration.js";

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
  if (base === "https://api.x.ai/v1")
    return {
      provider: "xai",
      base,
      image: ["grok-imagine-image-2.0"],
      video: ["grok-imagine-video-1.5"],
    };
  if (/^https:\/\/generativelanguage\.googleapis\.com\/v1beta(?:\/openai)?$/.test(base))
    return {
      provider: "gemini",
      base: base.replace(/\/openai$/, ""),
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

/** Identify explicit media outputs, keeping ordinary vision input models in Chat. */
export function mediaModelKind(id: string): Kind | undefined {
  if (
    /(?:^|\/)(?:gpt-image|hearth-image|grok-imagine-image|gemini-.*(?:-image|-banana)|imagen-|seedream|wan[\w.-]*-t2i)[\w.-]*$/i
      .test(id)
  ) return "image";
  if (
    /(?:^|\/)(?:hearth-video|grok-imagine-video|veo-|gemini-omni-|seedance|sora-|wan[\w.-]*-t2v)[\w.-]*$/i
      .test(id)
  ) return "video";
}

/** Produce only permitted pairs from saved accounts still bound to the same endpoint. */
export function mediaModelOptions(config: CoBunConfig, snapshot: ProviderProfilesSnapshot) {
  const options: Record<Kind, { provider: string; model: string; region?: string }[]> = {
    image: [],
    video: [],
  };
  for (const { id: provider, config: profile } of snapshot.profiles) {
    const active = config.providers[provider];
    if (
      !active || !profile.baseUrl || profile.oauth || active.oauth || !profile.apiKeyEnv
      || active.baseUrl !== profile.baseUrl || active.apiKeyEnv !== profile.apiKeyEnv
      || active.type !== profile.type || !["openai", "openai-compatible"].includes(profile.type)
      || (profile.apiKeyEnv === HEARTH_CREDENTIAL_SLOT && profile.baseUrl !== HEARTH_BASE_URL)
    ) continue;

    const models = configuredModelIds(active);
    for (const kind of ["image", "video"] as const) {
      const target = route(profile.baseUrl, kind);
      if (!target) continue;
      if (target.provider === "openai" && kind === "video") continue;
      const candidates = new Set(target[kind]);
      if (target.provider !== "vertex") {
        for (const model of models) {
          const info = active.modelCapabilities?.[model];
          const declared = info?.kind && info.kind !== "unknown"
            ? info.kind
            : mediaModelKind(model);
          if (declared === kind || (!declared && info?.outputModalities?.includes(kind)))
            candidates.add(model);
        }
      }
      for (const model of candidates) {
        if (
          !/^[\w-][\w./:-]{0,127}$/.test(model) || active.hiddenModels?.includes(model)
          || redactSecrets(model) !== model
          || validateManagedRuntimeChange(config, { provider, model })
        ) continue;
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

/** Resolve the selected account at execution time. Never fall back to a different key or provider. */
export function selectedMediaService(
  kind: Kind,
  config: CoBunConfig,
  snapshot: ProviderProfilesSnapshot,
) {
  const choice = kind === "image" ? snapshot.imageModel : snapshot.videoModel;
  if (
    !choice
    || !mediaModelOptions(config, snapshot)[kind].some(item =>
      item.provider === choice.provider && item.model === choice.model
    )
  ) return;
  const active = config.providers[choice.provider];
  const endpoint = active.baseUrl!;
  const slot = active.apiKeyEnv;
  const { provider, base } = route(endpoint, kind)!;
  return {
    config: { provider, base, model: choice.model },
    key: () =>
      config.providers[choice.provider] === active
        && active.baseUrl === endpoint && active.apiKeyEnv === slot
        ? active.apiKey
        : undefined,
  };
}
