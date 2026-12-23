import { mediaModelOptions } from "@cobun-oven/tools";
import { vertexOpenAIBase } from "@cobun-oven/shared";
import {
  endpointCredentialSlot,
  resolveCredentialSlot,
  saveProviderProfile,
} from "./ProviderProfileWrite.js";
import {
  CredentialsManager,
  configuredModelIds,
  HEARTH_CREDENTIAL_SLOT,
  type ProviderProfile,
  bindProviderCredential,
  revokeProviderCredential,
  hasInlineCredential,
  localizeCoBun,
  DEFAULT_CONFIG,
  ProviderProfileSchema,
  ProviderProfileStore,
  validateManagedRuntimeChange,
  type CoBunConfig,
} from "@cobun-oven/config";
import { ProviderSession } from "../oauth/ProviderSession.js";
import { oauthServices, type OAuthService } from "../oauth/ProviderGrants.js";
import { ChatGPTOAuth } from "./ChatGPTOAuth.js";
import { SignInError } from "../oauth/SignInError.js";
import { RESOURCE } from "../oauth/ChatGPTSignIn.js";
import { connectHearth } from "./HearthLogin.js";
import { redactSecrets } from "@cobun-oven/shared";

import { discoverProviderModels, normalizeProviderBaseUrl } from "../ModelDiscovery.js";
import { getProviderModelCandidates } from "../ModelCatalog.js";
import { PROVIDER_TEMPLATES, profileEnvVar, slugifyProviderId } from "./ProviderTemplates.js";
import { hasFixedProviderUrl, resolveProviderName } from "../../workspace-protocol/ProviderAuth.js";
import type {
  ProviderAuthAction,
  ProviderAuthResult,
  WebUiProviderProfileSummary,
} from "../../workspace-protocol/ProviderAuth.js";

export interface ProviderAuthDeps {
  store?: ProviderProfileStore;
  credentials?: CredentialsManager;
  env?: NodeJS.ProcessEnv;
  chatgpt?: ChatGPTOAuth;
  onDeviceCode?: (code: string) => void;
  oauthSession?: (provider: OAuthService) => ProviderSession;
  signal?: AbortSignal;
  hearthFetch?: typeof fetch;
  discoverModels?: typeof discoverProviderModels;
  activateProvider?: (providerId: string) => Promise<{ ok: boolean; message?: string }>;
}

const DEFAULT_OLLAMA_BASE_URL = DEFAULT_CONFIG.providers.ollama.baseUrl;

function isOllamaConfigured(
  saved: boolean,
  live: CoBunConfig["providers"][string] | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  if (saved) return true;
  if (env.OLLAMA_BASE_URL?.trim()) return true;
  if (live?.baseUrl && live.baseUrl.replace(/\/$/, "") !== DEFAULT_OLLAMA_BASE_URL) return true;
  if (live?.models && live.models.length > 0) return true;
  return false;
}

function resolveKeySource(
  type: string,
  apiKeyEnv: string | undefined,
  live: CoBunConfig["providers"][string] | undefined,
  saved: boolean,
  credentials: CredentialsManager,
  env: NodeJS.ProcessEnv,
): WebUiProviderProfileSummary["keySource"] {
  if (type === "ollama") return isOllamaConfigured(saved, live, env) ? "local" : "none";
  if (apiKeyEnv === HEARTH_CREDENTIAL_SLOT)
    return credentials.hasSecret(apiKeyEnv) ? "keychain" : "none";
  if (apiKeyEnv && Boolean(env[apiKeyEnv]?.trim())) return "env";
  if (live && hasInlineCredential(live)) return "env";
  if (apiKeyEnv && credentials.hasSecret(apiKeyEnv)) return "keychain";
  return "none";
}

function isConfiguredProvider(
  id: string,
  live: CoBunConfig["providers"][string] | undefined,
  saved: boolean,
  keySource: WebUiProviderProfileSummary["keySource"],
): boolean {
  if (saved || keySource !== "none") return true;
  return !Object.hasOwn(DEFAULT_CONFIG.providers, id) && Boolean(live);
}

function sanitizeDisplayUrl(raw?: string): string {
  if (!raw) return "";
  try {
    const parsed = normalizeProviderBaseUrl(raw);
    return redactSecrets(parsed.toString().replace(/\/$/, "")).slice(0, 240);
  } catch {
    return redactSecrets(raw).slice(0, 240);
  }
}

/** Return provider IDs configured for selection in the WebUI composer (plus the active provider). */
export function listConfiguredWebUiProviderIds(
  config: CoBunConfig,
  deps: Pick<ProviderAuthDeps, "store" | "credentials" | "env"> = {},
): string[] {
  const store = deps.store ?? new ProviderProfileStore();
  const credentials = deps.credentials ?? new CredentialsManager();
  const env = deps.env ?? process.env;
  const savedIds = new Set(store.read().profiles.map((profile) => profile.id));
  const configured: string[] = [];
  for (const [id, live] of Object.entries(config.providers)) {
    const preset = PROVIDER_TEMPLATES.find((entry) => entry.id === id);
    const saved = savedIds.has(id);
    const apiKeyEnv = live?.apiKeyEnv ?? (preset?.envVar || undefined);
    const keySource = resolveKeySource(live.type, apiKeyEnv, live, saved, credentials, env);
    if (id === config.provider.default || isConfiguredProvider(id, live, saved, keySource)) {
      configured.push(id);
    }
  }
  return configured;
}

/** Build a credential-safe inventory of configured and saved model providers for Settings. */
export function listWebUiProviderProfiles(
  config: CoBunConfig,
  deps: Pick<ProviderAuthDeps, "store" | "credentials" | "env"> = {},
): WebUiProviderProfileSummary[] {
  const store = deps.store ?? new ProviderProfileStore();
  const credentials = deps.credentials ?? new CredentialsManager();
  const env = deps.env ?? process.env;
  const snapshot = store.read();
  const savedById = new Map(snapshot.profiles.map((profile) => [profile.id, profile]));
  const ids = Array.from(
    new Set([
      ...snapshot.profiles.map((profile) => profile.id),
      ...Object.keys(config.providers),
    ]),
  );
  const items: WebUiProviderProfileSummary[] = [];
  for (const id of ids) {
    const saved = savedById.get(id);
    const live = config.providers[id];
    const preset = PROVIDER_TEMPLATES.find((entry) => entry.id === id);
    const type = saved?.config.type ?? live?.type ?? preset?.type;
    if (!type) continue;
    const apiKeyEnv = saved?.config.apiKeyEnv ?? live?.apiKeyEnv ?? (preset?.envVar || undefined);
    const keySource = saved?.config.oauth
      ? "oauth"
      : resolveKeySource(type, apiKeyEnv, live, Boolean(saved), credentials, env);
    const requiresApiKey = type !== "ollama" && keySource !== "oauth";
    const active = config.provider.default === id;
    if (!saved && !active && keySource === "none" && !preset) continue;
    const profile = saved?.config ?? live;
    const custom = !preset && !profile?.oauth && apiKeyEnv !== HEARTH_CREDENTIAL_SLOT
      && (type === "openai-compatible" || type === "anthropic-compatible");
    const autoDiscover = profile?.modelSource !== "manual";
    const manual = autoDiscover ? profile?.manualModels : profile?.models;
    const catalog = live?.baseUrl === profile?.baseUrl && live?.type === type ? live : profile;
    const visible = (model: string) =>
      redactSecrets(model) === model
      && !validateManagedRuntimeChange(config, { provider: id, model });
    items.push({
      id,
      name: redactSecrets(saved?.name || preset?.name || id).slice(0, 80),
      type,
      apiFormat: type === "deepseek"
        ? saved?.config.deepSeekApiFormat ?? live?.deepSeekApiFormat ?? preset?.deepSeekApiFormat
        : saved?.config.apiFormat ?? live?.apiFormat,
      baseUrl: sanitizeDisplayUrl(saved?.config.baseUrl ?? live?.baseUrl ?? preset?.baseUrl),
      active,
      savedProfile: Boolean(saved),
      ...(id === "hearth" && apiKeyEnv === HEARTH_CREDENTIAL_SLOT
        ? { hearthAccount: true, hearthRevision: saved?.updatedAt }
        : {}),
      requiresApiKey,
      hasKey: keySource !== "none",
      keySource,
      modelCount: catalog ? configuredModelIds(catalog).length : 0,
      ...(custom
        ? {
          autoDiscover,
          modelIds: manual?.filter(visible) ?? [],
          manualModelId: !autoDiscover && manual?.[0] && visible(manual[0]) ? manual[0] : undefined,
          hiddenModels: profile?.hiddenModels?.filter(visible) ?? [],
          catalog: autoDiscover ? catalog?.models?.filter(visible) ?? [] : [],
        }
        : {}),
    });
  }
  return items.sort((left, right) => {
    if (left.active !== right.active) return left.active ? -1 : 1;
    if (left.hasKey !== right.hasKey) return left.hasKey ? -1 : 1;
    if (left.savedProfile !== right.savedProfile) return left.savedProfile ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
}

function customNameTaken(
  config: CoBunConfig,
  store: ProviderProfileStore,
  name: string,
  editingId?: string,
) {
  return resolveProviderName(name, [
    ...PROVIDER_TEMPLATES,
    ...store.list(),
    ...Object.keys(config.providers).map(id => ({ id })),
  ], editingId).duplicate;
}

const duplicateName = {
  ok: false,
  message: "This provider name is already in use. Choose another name.",
};

const pendingChanges = new WeakSet<CoBunConfig>();

/** Save, activate, or delete a provider profile and OS-level API key without exposing secrets. */
export async function applyWebUiProviderAuthAction(
  config: CoBunConfig,
  action: ProviderAuthAction,
  deps: ProviderAuthDeps = {},
): Promise<ProviderAuthResult> {
  const store = deps.store ?? new ProviderProfileStore();
  const credentials = deps.credentials ?? new CredentialsManager();
  const env = deps.env ?? process.env;
  if (pendingChanges.has(config))
    return { ok: false, message: "Another provider change is in progress." };
  pendingChanges.add(config);
  try {
    return await changeProvider(config, action, { ...deps, store, credentials, env });
  } finally {
    pendingChanges.delete(config);
  }
}

type ChangeDeps =
  & ProviderAuthDeps
  & Required<Pick<ProviderAuthDeps, "store" | "credentials" | "env">>;

async function changeProvider(
  config: CoBunConfig,
  action: ProviderAuthAction,
  deps: ChangeDeps,
): Promise<ProviderAuthResult> {
  const { store, credentials, env } = deps;
  const discover = deps.discoverModels ?? discoverProviderModels;
  const needsFirstConnection = () =>
    !!deps.activateProvider
    && !listWebUiProviderProfiles(config, deps).some(item => item.active && item.hasKey);

  if (action.action === "oauth-login") {
    const provider = action.providerId;
    const service = oauthServices[provider];
    const id = "oauth-" + provider;
    const violation = validateManagedRuntimeChange(config, { provider: id });
    if (violation) return { ok: false, message: violation };
    if (store.get(id) || config.providers[id]) return duplicateName;
    const session = deps.oauthSession?.(provider) ?? new ProviderSession(provider, { env });
    try {
      return await session.connect(
        async (models, modelCapabilities) => {
          if (store.get(id) || config.providers[id]) throw Error("Profile already exists");
          const now = new Date().toISOString();
          const profile = ProviderProfileSchema.parse({
            id,
            name: service.name,
            createdAt: now,
            updatedAt: now,
            config: {
              type: "openai-compatible",
              oauth: provider,
              baseUrl: service.baseUrl,
              modelCapabilities,
              models,
            },
          });
          const result = await commitProfile(
            config,
            deps,
            profile,
            needsFirstConnection(),
            "",
            models.length,
            false,
          );
          if (!result.ok) throw Error("Profile not saved");
          return result;
        },
        deps.signal,
        config.language,
        deps.onDeviceCode,
      );
    } catch (error) {
      const failure = error instanceof SignInError
        ? error
        : new SignInError("exchange");
      return { ok: false, message: service.name + " · " + failure.describe(config.language) };
    }
  }

  if (action.action === "chatgpt-login") {
    const id = "chatgpt";
    const violation = validateManagedRuntimeChange(config, { provider: id });
    if (violation) return { ok: false, message: violation };
    if (store.get(id) || config.providers[id]) return duplicateName;
    try {
      return await (deps.chatgpt ?? new ChatGPTOAuth()).connect(
        async (models, firstSignIn, modelCapabilities) => {
          if (store.get(id) || config.providers[id]) throw Error("Profile already exists");
          const now = new Date().toISOString();
          const profile = ProviderProfileSchema.parse({
            id,
            name: "ChatGPT",
            createdAt: now,
            updatedAt: now,
            config: {
              type: "openai",
              oauth: "chatgpt",
              baseUrl: RESOURCE,
              models,
              modelCapabilities,
            },
          });
          const result = await commitProfile(
            config,
            deps,
            profile,
            needsFirstConnection(),
            "",
            models.length,
            false,
          );
          return { ...result, firstSignIn };
        },
        deps.signal,
        config.language,
      );
    } catch (error) {
      const failure = error instanceof SignInError
        ? error
        : new SignInError("storage");
      return { ok: false, message: failure.describe(config.language) };
    }
  }

  if (action.action === "hearth-login") {
    const violation = validateManagedRuntimeChange(config, { provider: "hearth" });
    if (violation) return { ok: false, message: violation };
    const existing = store.get("hearth");
    const current = existing?.config ?? config.providers.hearth;
    if (
      (current && current.apiKeyEnv !== HEARTH_CREDENTIAL_SLOT)
      || store.list().some(p => p.id !== "hearth" && p.config.apiKeyEnv === HEARTH_CREDENTIAL_SLOT)
    ) {
      return {
        ok: false,
        message: "A custom profile already uses Hearth. Rename it before signing in.",
      };
    }
    const login = await connectHearth(
      action,
      existing?.createdAt,
      deps.hearthFetch,
      config.language,
      existing,
    );
    if (!login.ok) return login;
    const activate = action.activate !== false || config.provider.default === "hearth";
    return commitProfile(config, deps, login.profile, activate, login.apiKey, login.count, false);
  }

  if (action.action === "activate") {
    const id = action.providerId;
    const violation = validateManagedRuntimeChange(config, { provider: id });
    if (violation) return { ok: false, message: violation };
    const saved = store.get(id);
    const missing = !Object.hasOwn(config.providers, id);
    if (missing && !saved) return { ok: false, message: "Provider not found." };
    const previous = store.read().activeProvider;
    if (saved) store.setActive(id);
    if (missing && saved) {
      config.providers[id] = { ...saved.config };
      bindProviderCredential(config.providers[id], credentials, env);
    }
    let activated = false;
    try {
      const switched = await deps.activateProvider?.(id);
      if (switched && !switched.ok) return switched;
      config.provider.default = id;
      activated = true;
      return { ok: true, providerId: id };
    } finally {
      if (!activated) {
        if (missing) delete config.providers[id];
        if (saved) store.setActive(previous);
      }
    }
  }

  if (action.action === "delete") {
    const id = action.providerId;
    const removed = store.get(id);
    const preset = PROVIDER_TEMPLATES.find((entry) => entry.id === id);
    const envVar = removed?.config.apiKeyEnv ?? config.providers[id]?.apiKeyEnv ?? preset?.envVar;
    if (envVar === HEARTH_CREDENTIAL_SLOT && id !== "hearth")
      return { ok: false, message: "Sign out from the Hearth account entry." };
    const stillShared = Boolean(
      envVar
        && store.list().some((candidate) =>
          candidate.id !== id && candidate.config.apiKeyEnv === envVar
        ),
    );
    const deleteSecret = envVar && !stillShared && credentials.hasSecret(envVar);
    if (!removed && !deleteSecret) {
      return { ok: false, message: `No saved credential found for ${id}.` };
    }
    if (config.provider.default === id) {
      const fallback =
        listConfiguredWebUiProviderIds(config, deps).find(candidate => candidate !== id)
          ?? Object.keys(config.providers).find(candidate => candidate !== id);
      if (fallback) {
        const switched = await deps.activateProvider?.(fallback);
        if (switched && !switched.ok) return switched;
        config.provider.default = fallback;
      }
    }
    const oauth = removed?.config.oauth;
    if (oauth && oauth !== "chatgpt" && id === "oauth-" + oauth) {
      await (deps.oauthSession?.(oauth) ?? new ProviderSession(oauth)).disconnect();
    }
    const revoked = removed?.config.oauth === "chatgpt"
      ? await (deps.chatgpt ?? new ChatGPTOAuth()).disconnect()
      : true;
    if (deleteSecret && envVar) credentials.deleteSecret(envVar);
    if (removed) store.delete(id);
    if (Object.hasOwn(config.providers, id)) revokeProviderCredential(config.providers[id]);
    if (
      Object.hasOwn(DEFAULT_CONFIG.providers, id)
      && !validateManagedRuntimeChange(config, { provider: id })
    ) {
      config.providers[id] = structuredClone(DEFAULT_CONFIG.providers[id]);
      bindProviderCredential(config.providers[id], credentials, env);
    } else {
      delete config.providers[id];
    }
    if (!revoked)
      return {
        ok: true,
        providerId: id,
        message: config.language === "en"
          ? "Signed out locally. Remove the grant in ChatGPT settings to finish disconnecting."
          : config.language === "zh-TW"
          ? "已在本機登出，請到 ChatGPT 設定撤銷授權。"
          : "已在本机退出，请到 ChatGPT 设置中撤销授权。",
      };
    return { ok: true, providerId: id };
  }

  const builtIn = PROVIDER_TEMPLATES.find((entry) => entry.id === action.preset);
  const isCustom = !builtIn;
  if (
    action.apiFormat
    && !["openai", "custom-openai", "deepseek", "tokendance"].includes(action.preset)
  )
    return { ok: false, message: "This provider has a fixed API protocol." };
  const rawName = builtIn?.name || action.name?.trim() || "";
  const id = isCustom
    ? slugifyProviderId(action.providerId || rawName)
    : builtIn.id;
  if (!id) {
    return { ok: false, message: "Enter a provider name using letters or numbers." };
  }
  if (
    isCustom && (
      id === "chatgpt" || PROVIDER_TEMPLATES.some(template => template.id === id)
      || customNameTaken(config, store, rawName, action.providerId)
    )
  ) return duplicateName;
  const violation = validateManagedRuntimeChange(config, { provider: id });
  if (violation) return { ok: false, message: violation };
  const existing = store.get(id);
  if (
    existing?.config.oauth || config.providers[id]?.oauth
    || !existing && id.startsWith("oauth-") && Object.hasOwn(oauthServices, id.slice(6))
  ) return duplicateName;
  if (
    existing?.config.apiKeyEnv === HEARTH_CREDENTIAL_SLOT
    || config.providers[id]?.apiKeyEnv === HEARTH_CREDENTIAL_SLOT
  )
    return { ok: false, message: "Sign in to Hearth to update this account." };
  if (isCustom && action.providerId && !existing && !Object.hasOwn(config.providers, id)) {
    return { ok: false, message: "This provider no longer exists." };
  }
  const name = rawName || existing?.name || id;
  let baseUrl: string;
  try {
    baseUrl = normalizeProviderBaseUrl(action.baseUrl).toString().replace(/\/$/, "");
  } catch (error: unknown) {
    return {
      ok: false,
      message: error instanceof Error ? redactSecrets(error.message) : "Enter a valid API URL.",
    };
  }
  if (builtIn?.id === "google-cloud" && !vertexOpenAIBase(action.baseUrl)) {
    return {
      ok: false,
      message: localizeCoBun(
        config.language,
        "Enter a Google Cloud Vertex AI URL with your project ID and location.",
        "请填写包含实际项目 ID 和区域的 Google Cloud Vertex AI 地址。",
        "請填寫包含實際專案 ID 和區域的 Google Cloud Vertex AI 網址。",
      ),
    };
  }
  if (builtIn && hasFixedProviderUrl(builtIn.id) && baseUrl !== builtIn.baseUrl) {
    return {
      ok: false,
      message: "This provider has a fixed API URL. Use a custom provider for other endpoints.",
    };
  }
  const type = isCustom
    ? action.preset === "custom-anthropic"
      ? "anthropic-compatible"
      : "openai-compatible"
    : builtIn.type;
  const requiresApiKey = type !== "ollama";
  const candidateKey = existing?.config.apiKeyEnv
    || (builtIn?.envVar || profileEnvVar(id));
  const credentialKey = resolveCredentialSlot(
    store,
    id,
    endpointCredentialSlot(id, baseUrl, candidateKey, builtIn),
  );
  const trimmedKey = action.apiKey?.trim() || "";
  const hasExistingKey = Boolean(
    credentialKey
      && (credentials.hasSecret(credentialKey) || Boolean(env[credentialKey]?.trim())),
  );
  if (requiresApiKey && !trimmedKey && !hasExistingKey) {
    return { ok: false, message: "Enter an API key." };
  }
  let activate = action.activate !== false || config.provider.default === id;
  const oldUrl = existing?.config.baseUrl ?? config.providers[id]?.baseUrl ?? builtIn?.baseUrl;
  const sameEndpoint = oldUrl?.replace(/\/$/, "") === baseUrl;
  if (requiresApiKey && !sameEndpoint && (!trimmedKey || env[credentialKey])) {
    return { ok: false, message: "Enter a dedicated API key for the new endpoint." };
  }
  const preview = action.action === "discover";
  if (preview && !isCustom) return { ok: false, message: "Select a custom provider." };
  const autoDiscover = preview || !isCustom || (action.autoDiscover ?? !action.modelId);
  const manual = isCustom && !preview
    ? Array.from(new Set(action.modelIds ?? (action.modelId ? [action.modelId] : [])))
    : [];
  const hiddenModels = isCustom && !preview ? Array.from(new Set(action.hiddenModels ?? [])) : [];
  if (!autoDiscover && !manual.length)
    return {
      ok: false,
      message: localizeCoBun(
        config.language,
        "Add a model ID or enable discovery.",
        "请添加模型 ID 或开启自动获取。",
        "請新增模型 ID 或開啟自動取得。",
      ),
    };
  // A different account, protocol or endpoint cannot inherit the old account's catalog.
  const reuse = !preview && autoDiscover && sameEndpoint && existing?.config.type === type
    && !trimmedKey
    && existing.config.modelSource !== "manual";
  let models = !autoDiscover ? manual : reuse ? existing.config.models : undefined;
  let modelCapabilities = reuse ? existing.config.modelCapabilities : undefined;
  let discoveredCount = 0;
  const effectiveKey = requiresApiKey
    ? trimmedKey
      || (credentialKey
        ? env[credentialKey] || credentials.getSecret(credentialKey) || undefined
        : undefined)
    : undefined;
  if (
    [...manual, ...hiddenModels].some(model =>
      redactSecrets(model) !== model || Object.hasOwn(Object.prototype, model)
      || (effectiveKey
        && (model === effectiveKey || effectiveKey.length >= 12 && model.includes(effectiveKey)))
    )
  )
    return { ok: false, message: "Enter a model ID, not an API key." };
  for (const model of manual) {
    const denied = validateManagedRuntimeChange(config, { provider: id, model });
    if (denied) return { ok: false, message: denied };
  }
  if (autoDiscover && (builtIn?.discoverModels || isCustom)) {
    try {
      const discovered = await discover({
        baseUrl,
        apiKey: effectiveKey,
        timeoutMs: 8_000,
        providerType: type,
        signal: deps.signal,
      });
      if (discovered.models.length > 0) {
        models = Array.from(new Set(discovered.models));
        modelCapabilities = discovered.modelCapabilities;
        discoveredCount = models.length;
      }
    } catch {
      // Keep a matching cached catalog. New gateways can supply a model ID instead.
    }
  }
  if (deps.signal?.aborted) return { ok: false, message: "Cancelled" };
  if (builtIn?.id === "google-ai-studio" && !models?.length) {
    return {
      ok: false,
      message: localizeCoBun(
        config.language,
        "Could not load Google AI Studio models. Check your API key and connection.",
        "未能获取 Google AI Studio 模型，请检查 API 密钥和网络连接。",
        "未能取得 Google AI Studio 模型，請檢查 API 金鑰和網路連線。",
      ),
    };
  }
  const manualModels = autoDiscover && manual.length ? manual : undefined;
  const selection = {
    models,
    modelCapabilities,
    manualModels,
    modelSource: autoDiscover ? undefined : "manual" as const,
    hiddenModels: hiddenModels.length ? hiddenModels : undefined,
  };
  const candidate = { type, baseUrl, apiKeyEnv: credentialKey, ...selection };
  const candidateConfig = { ...config, providers: { [id]: candidate } };
  if (isCustom && !getProviderModelCandidates(candidateConfig, id).length) {
    const now = new Date().toISOString();
    const media = mediaModelOptions(candidateConfig, {
      version: 1,
      profiles: [{ id, name, createdAt: now, updatedAt: now, config: candidate }],
    });
    if (media.image.length || media.video.length) activate = false;
    else
      return {
        ok: false,
        message: localizeCoBun(
          config.language,
          "No chat models found. Check the URL and key, or enter a model ID under Advanced.",
          "未获取到可用的对话模型，请检查地址和密钥，或在「高级」中填写模型 ID",
          "未取得可用的對話模型，請檢查位址和金鑰，或在「進階」中填寫模型 ID",
        ),
      };
  }

  if (preview)
    return {
      ok: true,
      catalog: (models ?? []).filter(model =>
        redactSecrets(model) === model
        && !validateManagedRuntimeChange(config, { provider: id, model })
      ),
    };

  // Another workspace can save a provider while model discovery is awaiting a response.
  if (isCustom && customNameTaken(config, store, name, action.providerId)) return duplicateName;
  const now = new Date().toISOString();
  const previousConfig = sameEndpoint && existing && existing.config.type === type
    ? existing.config
    : undefined;
  const profile = ProviderProfileSchema.parse({
    id,
    name,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    config: {
      ...previousConfig,
      type,
      baseUrl,
      apiKeyEnv: requiresApiKey ? credentialKey : undefined,
      apiFormat: builtIn?.id === "google-ai-studio"
        ? "chat-completions"
        : type === "deepseek"
        ? undefined
        : action.apiFormat ?? previousConfig?.apiFormat,
      deepSeekApiFormat: (type === "deepseek" ? action.apiFormat : undefined)
        ?? previousConfig?.deepSeekApiFormat ?? builtIn?.deepSeekApiFormat,
      ...selection,
    },
  });

  return commitProfile(config, deps, profile, activate, trimmedKey, discoveredCount, sameEndpoint);
}

async function commitProfile(
  config: CoBunConfig,
  deps: ChangeDeps,
  profile: ProviderProfile,
  activate: boolean,
  trimmedKey: string,
  discoveredCount: number,
  sameEndpoint: boolean,
): Promise<ProviderAuthResult> {
  const { store, credentials, env } = deps;
  const { id, config: { type } } = profile;
  const before = store.read();
  const existing = before.profiles.find(p => p.id === id);
  const previous = config.providers[id];
  const previousDefault = config.provider.default;
  const next = { ...(sameEndpoint && previous?.type === type ? previous : {}), ...profile.config };
  delete next.apiKey;
  bindProviderCredential(next, credentials, env);
  const restorePrevious = previous ? revokeProviderCredential(previous) : undefined;
  let committed = false;
  let undoCredential: (() => void) | undefined;
  try {
    undoCredential = saveProviderProfile(store, credentials, profile, activate, trimmedKey);
    config.providers[id] = next;
    if (activate) {
      const switched = await deps.activateProvider?.(id);
      if (switched && !switched.ok) return switched;
      config.provider.default = id;
    }
    committed = true;
  } finally {
    if (!committed) {
      revokeProviderCredential(next);
      config.provider.default = previousDefault;
      if (previous) config.providers[id] = previous;
      else delete config.providers[id];
      try {
        if (undoCredential) {
          if (existing) store.upsert(existing);
          else store.delete(id);
          store.setActive(before.activeProvider);
          for (const key of ["imageModel", "videoModel"] as const) {
            const choice = before[key];
            if (choice?.provider === id) store.setConversationModel(key, choice);
          }
        }
      } finally {
        undoCredential?.();
        restorePrevious?.();
      }
    }
  }
  return { ok: true, providerId: id, discoveredModels: discoveredCount };
}
