import type { CoBunConfig } from "../schema.js";

function migrateLegacySessionPath(sessionPath: string): string {
  const normalized = sessionPath.trim();
  if (/^\.cobun[\\/]sessions\.sqlite$/i.test(normalized)) {
    return ".cobun/sessions";
  }
  return normalized.replace(/\.(?:sqlite3?|db)$/i, ".sessions");
}

/** Normalize older session and provider names before validating the effective configuration. */
export function migrateLegacyConfig(config: CoBunConfig): CoBunConfig {
  if (config.session?.store === "sqlite" && typeof config.session.path === "string") {
    config.session = { store: "jsonl", path: migrateLegacySessionPath(config.session.path) };
  }
  const legacyId = config.provider?.default;
  if (legacyId !== "deepseek-openai" && legacyId !== "deepseek-anthropic") {
    return config;
  }
  const legacy = config.providers?.[legacyId];
  if (!legacy) return config;
  try {
    const url = new URL(legacy.baseUrl || "https://api.deepseek.com");
    if (url.protocol !== "https:" || url.hostname !== "api.deepseek.com") {
      return config;
    }
  } catch {
    return config;
  }

  config.providers.deepseek = {
    ...config.providers.deepseek,
    ...legacy,
    type: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKeyEnv: legacy.apiKeyEnv === "ANTHROPIC_AUTH_TOKEN"
      ? "DEEPSEEK_API_KEY"
      : legacy.apiKeyEnv || "DEEPSEEK_API_KEY",
    deepSeekApiFormat: legacyId === "deepseek-anthropic"
      ? "anthropic"
      : legacy.deepSeekApiFormat || "auto",
  };
  config.provider.default = "deepseek";
  delete config.providers[legacyId];
  return config;
}
