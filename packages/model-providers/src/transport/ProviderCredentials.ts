import { type ProviderRuntimeOptions } from "../types.js";
import { mergeSafeProviderHeaders } from "./ProviderHttp.js";

/** Unconfigured gateways must never inherit credentials for unrelated first-party hosts. */
export function credentialEnvironment(
  baseUrl: string,
  options: ProviderRuntimeOptions,
): string | undefined {
  if (options.apiKeyEnv) return options.apiKeyEnv;
  const url = URL.parse(baseUrl);
  if (!url || url.username || url.password || url.search || url.hash) return undefined;
  switch (url.origin) {
    case "https://api.openai.com":
      return "OPENAI_API_KEY";
    case "https://api.anthropic.com":
      return "ANTHROPIC_API_KEY";
    case "https://api.deepseek.com":
      return "DEEPSEEK_API_KEY";
    default:
      return undefined;
  }
}

/** A resolver is authoritative so removing a rotated credential cannot revive its old value. */
export function resolveCredential(
  baseUrl: string,
  options: ProviderRuntimeOptions,
  initialKey?: string,
) {
  if (options.apiKeyResolver) return options.apiKeyResolver();
  if (initialKey) return initialKey;
  const env = credentialEnvironment(baseUrl, options);
  return env ? process.env[env] : undefined;
}

/** Construct protected JSON request headers for the selected wire format. */
export function providerHeaders(
  options: ProviderRuntimeOptions,
  key: string | undefined,
  dialect: "chat" | "messages",
) {
  const messages = dialect === "messages";
  const auth = options.apiKeyHeader || (messages ? "x-api-key" : "Authorization");
  const prefix = options.apiKeyPrefix ?? (messages ? "" : "Bearer");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "CoBun",
  };
  if (messages) headers["anthropic-version"] = "2023-06-01";
  if (key) headers[auth] = prefix ? prefix.trimEnd() + " " + key : key;
  return mergeSafeProviderHeaders(
    headers,
    options.headers,
    messages ? [auth, "x-api-key"] : [auth],
  );
}
