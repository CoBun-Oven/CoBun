import type { ProviderRuntimeOptions } from "./types.js";

/** Data-only profile accepted from host applications. Internal dialects are selected by adapters. */
export type RuntimeProfile =
  & Omit<ProviderRuntimeOptions, "apiKeyResolver" | "accessToken" | "anthropicDialect" | "id">
  & {
    apiKey?: string;
  };

/** A bound profile owns credential resolution, including an empty or revoked result. */
export function profileCredential(profile: RuntimeProfile): string | undefined {
  if (Object.hasOwn(profile, "apiKey")) return profile.apiKey;
  return profile.apiKeyEnv ? process.env[profile.apiKeyEnv] : undefined;
}

/** Share request settings across chat, completion and embedding clients without copying keys. */
export function providerRuntimeOptions(
  id: string,
  profile: RuntimeProfile,
): ProviderRuntimeOptions {
  return {
    id,
    apiKeyEnv: profile.apiKeyEnv,
    apiKeyHeader: profile.apiKeyHeader,
    apiKeyPrefix: profile.apiKeyPrefix,
    headers: profile.headers,
    requestTimeoutMs: profile.requestTimeoutMs,
    streamTimeoutMs: profile.streamTimeoutMs,
    totalTimeoutMs: profile.totalTimeoutMs,
    maxRetries: profile.maxRetries,
    disablePreheat: profile.disablePreheat,
    apiFormat: profile.apiFormat,
    deepSeekApiFormat: profile.deepSeekApiFormat,
    deepSeekFiles: profile.deepSeekFiles,
    extraBody: profile.extraBody,
    capabilities: profile.capabilities,
    modelCapabilities: profile.modelCapabilities,
    apiKeyResolver: () => profileCredential(profile),
  };
}
