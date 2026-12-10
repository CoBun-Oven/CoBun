import { z } from "zod";

export const BUILTIN_PROVIDER_IDS = [
  "deepseek",
  "openai",
  "anthropic",
  "tokendance",
  "ollama",
] as const;

export const PROVIDER_AUTH_PRESETS = [
  ...BUILTIN_PROVIDER_IDS,
  "custom-openai",
  "custom-anthropic",
] as const;

export type ProviderAuthPreset = (typeof PROVIDER_AUTH_PRESETS)[number];

const ProviderIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/i);

export const ProviderAuthActionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("save"),
      preset: z.enum(PROVIDER_AUTH_PRESETS),
      providerId: ProviderIdSchema.optional(),
      name: z.string().trim().max(80).optional(),
      baseUrl: z.string().trim().min(1).max(4096),
      apiKey: z.string().max(16_384).optional(),
      activate: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("activate"),
      providerId: ProviderIdSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("delete"),
      providerId: ProviderIdSchema,
    })
    .strict(),
]);

export type ProviderAuthAction = z.infer<typeof ProviderAuthActionSchema>;

export interface WebUiProviderProfileSummary {
  id: string;
  name: string;
  type: string;
  baseUrl: string;
  active: boolean;
  savedProfile: boolean;
  requiresApiKey: boolean;
  hasKey: boolean;
  keySource: "keychain" | "env" | "local" | "none";
  modelCount: number;
}

export interface ProviderAuthResult {
  ok: boolean;
  message?: string;
  providerId?: string;
  discoveredModels?: number;
}

/** Public metadata for a built-in connection option in Settings. */
export interface ProviderFormPreset {
  id: (typeof BUILTIN_PROVIDER_IDS)[number];
  name: string;
  baseUrl: string;
  requiresApiKey: boolean;
}
