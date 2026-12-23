import {
  ProviderProfileStore,
  HearthMediaSchema,
  hasInlineCredential,
  validateManagedRuntimeChange,
  type CoBunConfig,
} from "@cobun-oven/config";
import { profileCredential } from "@cobun-oven/model-providers";
import { discoverProviderModels } from "./ModelDiscovery.js";
import { profileSession } from "./oauth/ProfileSession.js";

type Profile = CoBunConfig["providers"][string];
interface Refresh {
  source: string;
  pending?: Promise<boolean>;
  expires: number;
}
const refreshes = new WeakMap<Profile, Refresh>();

function catalogSource(id: string, profile: Profile) {
  return JSON.stringify([
    id,
    profile.type,
    profile.oauth,
    profile.baseUrl,
    profile.modelSource,
    profile.apiKeyEnv,
  ]);
}

/** Refresh a configured profile only. No URL or credential comes from the browser. */
export async function refreshCatalog(
  config: CoBunConfig,
  id: string,
  timeoutMs = 5000,
  fetchImpl: typeof fetch = fetch,
  store = new ProviderProfileStore(),
): Promise<boolean> {
  const profile = config.providers[id];
  if (
    !Object.hasOwn(config.providers, id) || !profile?.baseUrl || profile.modelSource === "manual"
    || validateManagedRuntimeChange(config, { provider: id })
  ) return false;
  const source = catalogSource(id, profile);
  const current = refreshes.get(profile);
  if (current?.source === source) {
    if (current.pending) return current.pending;
    if (current.expires > Date.now()) return false;
  }
  const saved = hasInlineCredential(profile) ? undefined : store.get(id);
  const persist = saved && catalogSource(id, saved.config) === source ? saved : undefined;
  const baseUrl = profile.baseUrl;
  const refresh: Refresh = { source, expires: 0 };
  refreshes.set(profile, refresh);
  const load = async () => {
    if (profile.oauth)
      return profileSession(id, profile).refreshCatalog(AbortSignal.timeout(timeoutMs));
    const apiKey = profileCredential(profile);
    if (!apiKey && profile.type !== "ollama") return;
    return discoverProviderModels({
      baseUrl,
      providerType: profile.type,
      apiKey,
      timeoutMs,
      fetchImpl,
    });
  };
  refresh.pending = load().then(catalog => {
    if (
      !catalog?.models.length || ("capabilitiesPending" in catalog && catalog.capabilitiesPending)
      || config.providers[id] !== profile
      || refreshes.get(profile) !== refresh || catalogSource(id, profile) !== source
      || validateManagedRuntimeChange(config, { provider: id })
    ) return false;
    if ("pendingModels" in catalog && Array.isArray(catalog.pendingModels)) {
      for (const model of catalog.pendingModels) {
        const previous = profile.modelCapabilities?.[model];
        if (previous) catalog.modelCapabilities[model] = { ...previous };
      }
    }
    const media = "hearthMedia" in catalog
      ? HearthMediaSchema.safeParse(catalog.hearthMedia).data
      : undefined;
    if (persist) {
      try {
        const next = { ...persist.config };
        next.models = [...catalog.models];
        if (media) next.hearthMedia = media;
        next.modelCapabilities = { ...persist.config.modelCapabilities };
        mergeCapabilities(next, catalog.modelCapabilities);
        if (!store.updateCatalog(persist, next)) return false;
      } catch {
        // A read-only profile store should not disable live model discovery.
      }
    }
    // Update in place for running adapters. A successful response replaces previous
    // discoveries (including fields no longer reported), never manual wildcard rules.
    const models = profile.models ??= [];
    models.splice(0, models.length, ...catalog.models);
    if (media) profile.hearthMedia = media;
    mergeCapabilities(profile, catalog.modelCapabilities);
    return true;
  }).catch(() => false);
  const ok = await refresh.pending;
  refresh.expires = Date.now() + (ok ? 300000 : 30000);
  delete refresh.pending;
  return ok;
}

function mergeCapabilities(
  profile: Profile,
  discovered: NonNullable<Profile["modelCapabilities"]>,
) {
  const capabilities = profile.modelCapabilities ??= {};
  for (const [key, previous] of Object.entries(capabilities)) {
    if (key.includes("*")) continue;
    if (profile.oauth || previous.kind !== undefined) delete capabilities[key];
  }
  for (const [model, values] of Object.entries(discovered)) {
    capabilities[model] = { ...values, ...capabilities[model] };
  }
}
