import { validateManagedRuntimeChange, type CoBunConfig } from "@cobun-oven/config";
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
  return JSON.stringify([id, profile.type, profile.oauth, profile.baseUrl, profile.modelSource]);
}

/** Refresh a configured profile only. No URL or credential comes from the browser. */
export async function refreshCatalog(
  config: CoBunConfig,
  id: string,
  timeoutMs = 5000,
  fetchImpl: typeof fetch = fetch,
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
      !catalog?.models.length || config.providers[id] !== profile
      || refreshes.get(profile) !== refresh || catalogSource(id, profile) !== source
      || validateManagedRuntimeChange(config, { provider: id })
    ) return false;
    // Update in place for running adapters. A successful response replaces previous
    // discoveries (including fields no longer reported), never manual wildcard rules.
    const models = profile.models ??= [];
    models.splice(0, models.length, ...catalog.models);
    const capabilities = profile.modelCapabilities ??= {};
    for (const [key, previous] of Object.entries(capabilities)) {
      if (key.includes("*")) continue;
      if (profile.oauth || previous.kind !== undefined) delete capabilities[key];
    }
    for (const [model, values] of Object.entries(catalog.modelCapabilities)) {
      capabilities[model] = { ...values, ...capabilities[model] };
    }
    return true;
  }).catch(() => false);
  const ok = await refresh.pending;
  refresh.expires = Date.now() + (ok ? 300000 : 30000);
  delete refresh.pending;
  return ok;
}
