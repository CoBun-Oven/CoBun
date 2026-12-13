import type { ProviderConfig } from "../schema.js";
import type { CredentialsManager } from "./Credentials.js";

export const HEARTH_BASE_URL = "https://api.norabrown.studio/v1";
export const HEARTH_CREDENTIAL_SLOT = "COBUN_HEARTH_ACCOUNT_KEY";

type SecretReader = Pick<CredentialsManager, "getSecret">;
const inlineBindings = new WeakSet<ProviderConfig>();

/** Expose an inline credential's presence to inventory without reading a secure store. */
export function hasInlineCredential(provider: ProviderConfig): boolean {
  const value: unknown = Object.getOwnPropertyDescriptor(provider, "apiKey")?.value;
  return inlineBindings.has(provider) || (typeof value === "string" && Boolean(value.trim()));
}

/** Resolve a provider's own credential slot per request. Never enumerate secrets in config snapshots. */
export function bindProviderCredential(
  provider: ProviderConfig,
  credentials: SecretReader,
  env: NodeJS.ProcessEnv,
  preferEnvironment = false,
): void {
  const slot = provider.apiKeyEnv;
  const initial = Object.getOwnPropertyDescriptor(provider, "apiKey")?.value as string | undefined;
  let inline = initial;
  let environmentFirst = preferEnvironment;
  if (inline) inlineBindings.add(provider);
  else inlineBindings.delete(provider);
  Object.defineProperty(provider, "apiKey", {
    configurable: true,
    enumerable: false,
    get() {
      if (slot === HEARTH_CREDENTIAL_SLOT) {
        return provider.baseUrl === HEARTH_BASE_URL && provider.type === "openai-compatible"
          ? credentials.getSecret(slot) ?? undefined
          : undefined;
      }
      if (inline && !environmentFirst) return inline;
      if (!slot) return inline;
      const variable = Object.hasOwn(env, slot) ? env[slot] : undefined;
      return variable || inline || credentials.getSecret(slot) || undefined;
    },
    set(value: string | undefined) {
      inline = value;
      environmentFirst = false;
      if (value) inlineBindings.add(provider);
      else inlineBindings.delete(provider);
    },
  });
}

/** Detach retired clients from a slot that may subsequently be assigned to another endpoint. */
export function revokeProviderCredential(provider: ProviderConfig): () => void {
  const prior = Object.getOwnPropertyDescriptor(provider, "apiKey");
  const hadInlineBinding = inlineBindings.has(provider);
  inlineBindings.delete(provider);
  Object.defineProperty(provider, "apiKey", {
    configurable: true,
    enumerable: false,
    value: undefined,
    writable: true,
  });
  return () => {
    if (prior) Object.defineProperty(provider, "apiKey", prior);
    else delete provider.apiKey;
    if (hadInlineBinding) inlineBindings.add(provider);
  };
}
