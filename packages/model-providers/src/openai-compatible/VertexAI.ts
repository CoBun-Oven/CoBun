import type { ProviderRuntimeOptions } from "../types.js";

export { vertexOpenAIBase } from "@cobun-oven/shared";

/** Cloud API keys use a dedicated header. Access tokens and explicitly configured auth stay intact. */
export function vertexAuth(options: ProviderRuntimeOptions, key?: string): ProviderRuntimeOptions {
  if (
    options.apiKeyHeader || options.apiKeyPrefix !== undefined || options.accessToken
    || !key || !/^(?:AQ\.|AIza)/.test(key)
  ) return options;
  return { ...options, apiKeyHeader: "x-goog-api-key", apiKeyPrefix: "" };
}
