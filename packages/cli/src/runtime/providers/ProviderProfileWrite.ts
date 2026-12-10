import type { CredentialsManager, ProviderProfile, ProviderProfileStore } from "@cobun-oven/config";
import { profileEnvVar } from "./ProviderTemplates.js";

/** Pick a credential slot without overwriting a different profile's key. */
export function resolveCredentialSlot(
  store: Pick<ProviderProfileStore, "list">,
  id: string,
  candidate: string,
): string {
  return store.list().some(profile => profile.id !== id && profile.config.apiKeyEnv === candidate)
    ? profileEnvVar(id)
    : candidate;
}

/** Store a profile and compensate for a failed write to its separate metadata store. */
export function saveProviderProfile(
  store: Pick<ProviderProfileStore, "upsert">,
  credentials: Pick<CredentialsManager, "getSecret" | "storeSecret" | "deleteSecret">,
  profile: ProviderProfile,
  activate: boolean,
  secret?: string,
): void {
  const slot = profile.config.apiKeyEnv;
  const previous = slot && secret ? credentials.getSecret(slot) : null;
  if (slot && secret) credentials.storeSecret(slot, secret);
  try {
    store.upsert(profile, { activate });
  } catch (error: unknown) {
    if (slot && secret && credentials.getSecret(slot) === secret) {
      if (previous) credentials.storeSecret(slot, previous);
      else credentials.deleteSecret(slot);
    }
    throw error;
  }
}
