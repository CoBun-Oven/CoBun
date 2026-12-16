import { createHash } from "node:crypto";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import {
  BUILTIN_PROVIDER_IDS,
  resolveProviderName,
  type ProviderFormPreset,
} from "../../workspace-protocol/ProviderAuth.js";

export interface ProviderTemplate {
  id: string;
  name: string;
  envVar: string;
  type:
    | "openai"
    | "anthropic"
    | "openai-compatible"
    | "anthropic-compatible"
    | "deepseek"
    | "ollama";
  baseUrl: string;
  discoverModels: boolean;
  requiresApiKey?: boolean;
  deepSeekApiFormat?: "auto" | "chat-completions" | "responses" | "anthropic";
}

function builtin(
  id: ProviderFormPreset["id"],
  name: string,
): ProviderTemplate & ProviderFormPreset {
  const provider = DEFAULT_CONFIG.providers[id];
  return {
    id,
    name,
    type: provider.type,
    baseUrl: provider.baseUrl ?? "",
    envVar: provider.apiKeyEnv ?? "",
    requiresApiKey: provider.type !== "ollama",
    discoverModels: true,
    deepSeekApiFormat: provider.deepSeekApiFormat,
  };
}

/** Built-in account templates shared by terminal login and the settings host. */
const builtinNames: Record<ProviderFormPreset["id"], string> = {
  deepseek: "DeepSeek",
  openai: "OpenAI",
  anthropic: "Anthropic",
  tokendance: "TokenDance",
  "google-ai-studio": "Google AI Studio",
  "google-cloud": "Google Cloud",
  ollama: "Ollama (local)",
};

export const PROVIDER_TEMPLATES = BUILTIN_PROVIDER_IDS.map(id => builtin(id, builtinNames[id]));

/** Publish form metadata without transporting runtime provider configuration. */
export const PROVIDER_FORM_PRESETS: ProviderFormPreset[] = PROVIDER_TEMPLATES.map(
  ({ id, name, baseUrl, requiresApiKey }) => ({ id, name, baseUrl, requiresApiKey }),
);

/** Derive the private credential slot for a custom or colliding profile ID. */
export function profileEnvVar(id: string): string {
  const digest = createHash("sha256").update(id).digest("hex").toUpperCase();
  return `COBUN_PROFILE_${digest}_API_KEY`;
}

/** Normalize a user-facing profile name into its bounded storage ID. */
export function slugifyProviderId(value: string): string {
  return resolveProviderName(value).id;
}
