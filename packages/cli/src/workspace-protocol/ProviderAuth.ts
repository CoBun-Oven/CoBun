import { z } from "zod";

export const BUILTIN_PROVIDER_IDS = [
  "deepseek",
  "openai",
  "google-ai-studio",
  "google-cloud",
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

/** Google Cloud requires the account’s project and location in its endpoint. */
export function hasFixedProviderUrl(preset: ProviderAuthPreset): boolean {
  return preset !== "ollama" && preset !== "google-cloud"
    && BUILTIN_PROVIDER_IDS.some(id => id === preset);
}

/** Resolve a display name and its storage ID identically in Settings and the provider service. */
export function resolveProviderName(
  value: string,
  providers: readonly { id: string; name?: string }[] = [],
  editingId = "",
) {
  const normalize = (name: string) =>
    name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const name = normalize(value);
  const id = value.trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 64);
  const duplicate = Boolean(name)
    && (name === "hearth" || id === "hearth" || name === "chatgpt" || id === "chatgpt"
      || providers.some(provider =>
        provider.id !== editingId && (
          normalize(provider.id) === name || normalize(provider.name ?? "") === name
          || (id && provider.id.toLowerCase() === id)
        )
      ));
  return { id, duplicate };
}

const ProviderIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/i);

export const ManualModelIdSchema = z.string().trim().min(1).max(200)
  .refine(id =>
    id !== "__auto__" && !/\s/u.test(id)
    && [...id].every(char => char >= " " && char.charCodeAt(0) !== 127)
  );

export const ProviderAuthActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("chatgpt-login") }).strict(),
  z.object({
    action: z.literal("oauth-login"),
    providerId: z.enum(["minimax-cn", "minimax", "openrouter", "huggingface"]),
  }).strict(),
  z.object({
    action: z.literal("hearth-login"),
    contact: z.string().trim().min(1).max(254),
    password: z.string().min(1).max(128),
    activate: z.boolean().optional(),
  }).strict(),
  z
    .object({
      action: z.enum(["save", "discover"]),
      preset: z.enum(PROVIDER_AUTH_PRESETS),
      providerId: ProviderIdSchema.optional(),
      name: z.string().trim().max(80).optional(),
      modelId: ManualModelIdSchema.optional(),
      modelIds: z.array(ManualModelIdSchema).max(1000).optional(),
      autoDiscover: z.boolean().optional(),
      hiddenModels: z.array(z.string().trim().min(1).max(1024).regex(/^[^\p{Cc}]+$/u)).max(1000)
        .optional(),
      apiFormat: z.enum(["auto", "chat-completions", "responses"]).optional(),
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
  hearthAccount?: boolean;
  hearthRevision?: string;
  requiresApiKey: boolean;
  hasKey: boolean;
  keySource: "oauth" | "keychain" | "env" | "local" | "none";
  modelCount: number;
  manualModelId?: string;
  modelIds?: string[];
  autoDiscover?: boolean;
  hiddenModels?: string[];
  catalog?: string[];
  apiFormat?: "auto" | "chat-completions" | "responses" | "anthropic";
}

export interface ProviderAuthResult {
  ok: boolean;
  message?: string;
  providerId?: string;
  discoveredModels?: number;
  catalog?: string[];
  firstSignIn?: boolean;
}

/** Public metadata for a built-in connection option in Settings. */
export interface ProviderFormPreset {
  id: (typeof BUILTIN_PROVIDER_IDS)[number];
  name: string;
  baseUrl: string;
  requiresApiKey: boolean;
}
