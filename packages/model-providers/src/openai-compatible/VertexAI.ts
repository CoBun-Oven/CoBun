import type { ProviderRuntimeOptions } from "../types.js";

/** Accept a Vertex project location or its OpenAI-compatible endpoint, never a lookalike gateway. */
export function vertexOpenAIBase(baseUrl: string): string | undefined {
  const url = URL.parse(baseUrl);
  if (
    !url || url.protocol !== "https:" || url.port || url.username || url.password
    || url.search || url.hash
    || !/^(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com$/.test(url.hostname)
  ) return undefined;
  const path = url.pathname.replace(/\/+$/, "").replace(/\/endpoints\/openapi$/, "");
  if (!/^\/v1(?:beta1)?\/projects\/[a-z0-9.-]+\/locations\/[a-z0-9-]+$/.test(path))
    return undefined;
  return url.origin + path + "/endpoints/openapi";
}

/** Cloud API keys use a dedicated header. Access tokens and explicitly configured auth stay intact. */
export function vertexAuth(options: ProviderRuntimeOptions, key?: string): ProviderRuntimeOptions {
  if (
    options.apiKeyHeader || options.apiKeyPrefix !== undefined || options.accessToken
    || !key || !/^(?:AQ\.|AIza)/.test(key)
  ) return options;
  return { ...options, apiKeyHeader: "x-goog-api-key", apiKeyPrefix: "" };
}
