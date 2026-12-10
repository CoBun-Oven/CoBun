import { resolveCredentialSlot, saveProviderProfile } from "./ProviderProfileWrite.js";
import {
  CredentialsManager,
  DEFAULT_CONFIG,
  ProviderProfileSchema,
  ProviderProfileStore,
  validateManagedRuntimeChange,
  type CoBunConfig,
} from "@cobun-oven/config";
import { redactSecrets } from "@cobun-oven/shared";
import { discoverProviderModels, normalizeProviderBaseUrl } from "../ModelDiscovery.js";
import { PROVIDER_TEMPLATES, profileEnvVar, slugifyProviderId } from "./ProviderTemplates.js";
import type {
  ProviderAuthAction,
  ProviderAuthResult,
  WebUiProviderProfileSummary,
} from "../../workspace-protocol/ProviderAuth.js";

export interface ProviderAuthDeps {
  store?: ProviderProfileStore;
  credentials?: CredentialsManager;
  env?: NodeJS.ProcessEnv;
  discoverModels?: typeof discoverProviderModels;
  activateProvider?: (providerId: string) => Promise<{ ok: boolean; message?: string }>;
}

function attachLazyApiKey(
  providerConfig: CoBunConfig["providers"][string],
  credentials: CredentialsManager,
  env: NodeJS.ProcessEnv,
): void {
  if (!providerConfig.apiKeyEnv) return;
  const envVar = providerConfig.apiKeyEnv;
  let assignedKey: string | undefined;
  Object.defineProperty(providerConfig, "apiKey", {
    get() {
      if (assignedKey !== undefined) return assignedKey;
      const fromEnv = env[envVar];
      if (fromEnv) return fromEnv;
      return credentials.getSecret(envVar) || undefined;
    },
    set(val: string | undefined) {
      assignedKey = val;
    },
    configurable: true,
    enumerable: false,
  });
}

const DEFAULT_OLLAMA_BASE_URL = DEFAULT_CONFIG.providers.ollama.baseUrl;

function hasDirectInlineApiKey(provider?: CoBunConfig["providers"][string]): boolean {
  if (!provider) return false;
  const descriptor = Object.getOwnPropertyDescriptor(provider, "apiKey");
  return typeof descriptor?.value === "string" && descriptor.value.trim().length > 0;
}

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
  if (apiKeyEnv && credentials.hasSecret(apiKeyEnv)) return "keychain";
  if (apiKeyEnv && Boolean(env[apiKeyEnv]?.trim())) return "env";
  if (hasDirectInlineApiKey(live)) return "env";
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
    const keySource = resolveKeySource(type, apiKeyEnv, live, Boolean(saved), credentials, env);
    const requiresApiKey = type !== "ollama";
    const active = config.provider.default === id;
    if (!saved && !active && keySource === "none" && !preset) continue;
    items.push({
      id,
      name: redactSecrets(saved?.name || preset?.name || id).slice(0, 80),
      type,
      baseUrl: sanitizeDisplayUrl(saved?.config.baseUrl ?? live?.baseUrl ?? preset?.baseUrl),
      active,
      savedProfile: Boolean(saved),
      requiresApiKey,
      hasKey: keySource !== "none",
      keySource,
      modelCount: saved?.config.models?.length ?? live?.models?.length ?? 0,
    });
  }
  return items.sort((left, right) => {
    if (left.active !== right.active) return left.active ? -1 : 1;
    if (left.hasKey !== right.hasKey) return left.hasKey ? -1 : 1;
    if (left.savedProfile !== right.savedProfile) return left.savedProfile ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
}

/** Save, activate, or delete a provider profile and OS-level API key without exposing secrets. */
export async function applyWebUiProviderAuthAction(
  config: CoBunConfig,
  action: ProviderAuthAction,
  deps: ProviderAuthDeps = {},
): Promise<ProviderAuthResult> {
  const store = deps.store ?? new ProviderProfileStore();
  const credentials = deps.credentials ?? new CredentialsManager();
  const env = deps.env ?? process.env;
  const discover = deps.discoverModels ?? discoverProviderModels;

  if (action.action === "activate") {
    const saved = store.get(action.providerId);
    if (!config.providers[action.providerId] && saved) {
      config.providers[action.providerId] = { ...saved.config };
      attachLazyApiKey(config.providers[action.providerId], credentials, env);
    }
    if (!config.providers[action.providerId]) {
      return { ok: false, message: `Provider not found: ${action.providerId}` };
    }
    const violation = validateManagedRuntimeChange(config, { provider: action.providerId });
    if (violation) return { ok: false, message: violation };
    if (saved) store.upsert(saved, { activate: true });
    if (deps.activateProvider) {
      const switched = await deps.activateProvider(action.providerId);
      if (!switched.ok) return switched;
    } else {
      config.provider.default = action.providerId;
    }
    return { ok: true, providerId: action.providerId };
  }

  if (action.action === "delete") {
    const id = action.providerId;
    const removed = store.delete(id);
    const preset = PROVIDER_TEMPLATES.find((entry) => entry.id === id);
    const envVar = removed?.config.apiKeyEnv ?? config.providers[id]?.apiKeyEnv ?? preset?.envVar;
    const stillShared = Boolean(
      envVar && store.list().some((candidate) => candidate.config.apiKeyEnv === envVar),
    );
    const deletedSecret = Boolean(envVar && !stillShared && credentials.deleteSecret(envVar));
    if (!removed && !deletedSecret) {
      return { ok: false, message: `No saved credential found for ${id}.` };
    }
    if (!Object.hasOwn(DEFAULT_CONFIG.providers, id)) {
      delete config.providers[id];
    } else {
      config.providers[id] = structuredClone(DEFAULT_CONFIG.providers[id]);
      attachLazyApiKey(config.providers[id], credentials, env);
    }
    if (config.provider.default === id) {
      const fallback = listConfiguredWebUiProviderIds(config, { store, credentials, env }).find(
        (candidate) => candidate !== id,
      ) ?? Object.keys(config.providers)[0];
      if (fallback && fallback !== id) {
        if (deps.activateProvider) await deps.activateProvider(fallback).catch(() => {});
        else config.provider.default = fallback;
      }
    }
    return { ok: true, providerId: id };
  }

  const builtIn = PROVIDER_TEMPLATES.find((entry) => entry.id === action.preset);
  const isCustom = !builtIn;
  const rawName = action.name?.trim() || builtIn?.name || "";
  const id = isCustom
    ? slugifyProviderId(action.providerId || rawName)
    : builtIn.id;
  if (!id) {
    return { ok: false, message: "Enter a provider name using letters or numbers." };
  }
  const existing = store.get(id);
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
  const type = isCustom
    ? action.preset === "custom-anthropic"
      ? "anthropic-compatible"
      : "openai-compatible"
    : builtIn.type;
  const requiresApiKey = type !== "ollama";
  const candidateKey = existing?.config.apiKeyEnv
    || (builtIn?.envVar || profileEnvVar(id));
  const credentialKey = resolveCredentialSlot(store, id, candidateKey);
  const trimmedKey = action.apiKey?.trim() || "";
  const hasExistingKey = Boolean(
    credentialKey
      && (credentials.hasSecret(credentialKey) || Boolean(env[credentialKey]?.trim())),
  );
  if (requiresApiKey && !trimmedKey && !hasExistingKey) {
    return { ok: false, message: "Enter an API key." };
  }
  const activate = action.activate !== false;
  if (activate) {
    const violation = validateManagedRuntimeChange(config, { provider: id });
    if (violation) return { ok: false, message: violation };
  }

  const sameEndpoint = existing?.config.baseUrl === baseUrl;
  let models = sameEndpoint ? existing?.config.models : undefined;
  let modelCapabilities = sameEndpoint ? existing?.config.modelCapabilities : undefined;
  let discoveredCount = 0;
  const effectiveKey = trimmedKey
    || (credentialKey
      ? env[credentialKey] || credentials.getSecret(credentialKey) || undefined
      : undefined);
  if (builtIn?.discoverModels || type === "openai-compatible") {
    try {
      const discovered = await discover({
        baseUrl,
        apiKey: effectiveKey,
        timeoutMs: 8_000,
        ...(type === "ollama" ? { providerType: "ollama" } : {}),
      });
      if (discovered.models.length > 0) {
        models = discovered.models;
        modelCapabilities = discovered.modelCapabilities;
        discoveredCount = discovered.models.length;
      }
    } catch {
      // Custom gateways may omit /models; still save the profile and key cleanly.
    }
  }

  const now = new Date().toISOString();
  const previousConfig = existing && existing.config.type === type ? existing.config : undefined;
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
      deepSeekApiFormat: builtIn?.deepSeekApiFormat ?? previousConfig?.deepSeekApiFormat,
      models,
      modelCapabilities,
    },
  });

  saveProviderProfile(store, credentials, profile, activate, trimmedKey);

  config.providers[id] = {
    ...(config.providers[id]?.type === type ? config.providers[id] : {}),
    ...profile.config,
  };
  attachLazyApiKey(config.providers[id], credentials, env);

  if (activate) {
    if (deps.activateProvider) {
      const switched = await deps.activateProvider(id);
      if (!switched.ok) return switched;
    } else {
      config.provider.default = id;
    }
  }

  return { ok: true, providerId: id, discoveredModels: discoveredCount };
}
