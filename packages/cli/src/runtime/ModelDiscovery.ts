import {
  isSafeTokenLimit,
  normalizeModelEntries,
  type DiscoveredModelCapabilities,
} from "./ModelCatalogEntries.js";
import { mediaModelKind } from "@cobun-oven/tools";
import { vertexOpenAIBase } from "@cobun-oven/model-providers";
import { z } from "zod";
import { HEARTH_BASE_URL, HearthMediaSchema, type CoBunConfig } from "@cobun-oven/config";
import { isChatModelKind } from "./ModelCatalog.js";
import {
  AI_STUDIO_BASE,
  AI_STUDIO_OPENAI_BASE,
  readResponseTextWithinLimit,
} from "@cobun-oven/shared";

const catalogRows = z.array(z.unknown()).max(10000);
const ModelListSchema = z.union([
  z.object({ data: catalogRows }),
  z.object({ models: catalogRows }),
  catalogRows,
]);

const DiscoveryUrlSchema = z
  .string()
  .url()
  .max(4096)
  .transform((value) => new URL(value));

export interface DiscoveredProviderModels {
  baseUrl: string;
  modelsEndpoint: string;
  capabilitiesPending?: boolean;
  pendingModels?: string[];
  hearthMedia?: z.infer<typeof HearthMediaSchema>;
  models: string[];
  modelCapabilities: Record<string, DiscoveredModelCapabilities>;
}

export interface ModelDiscoveryOptions {
  baseUrl: string;
  apiKey?: string;
  providerType?: CoBunConfig["providers"][string]["type"];
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const studioCatalog = z.object({
  models: z.array(
    z.object({
      name: z.string(),
      supportedGenerationMethods: z.array(z.string()).optional(),
    }).passthrough(),
  ).max(1000),
});

// Native discovery includes limits and model methods that the compatibility API omits.
function studioEntries(json: unknown) {
  return studioCatalog.parse(json).models.flatMap(
    ({ name, supportedGenerationMethods, ...fields }) => {
      const id = /^models\/([\w.-]+)$/.exec(name)?.[1];
      if (
        !id
        || /(?:^|-)(?:embed\w*|tts|audio|live|robotics|computer-use|deep-research)(?:-|$)/i.test(id)
      ) return [];
      // The Gemini media adapters use Interactions, not Imagen/Veo prediction jobs.
      if (/^(?:imagen|veo)-/i.test(id)) return [];
      const media = mediaModelKind(id);
      if (
        !media && supportedGenerationMethods
        && !supportedGenerationMethods.includes("generateContent")
      ) return [];
      return [{ ...fields, id }];
    },
  );
}

const MAX_MODEL_RESPONSE_BYTES = 8 * 1024 * 1024;

/** Resolve the exact API base address without persisting URL credentials. */
export function normalizeProviderBaseUrl(baseUrl: string): URL {
  const parsed = DiscoveryUrlSchema.safeParse(baseUrl.trim());
  if (!parsed.success) throw new Error("Enter a valid provider API URL.");
  const base = parsed.data;
  if (base.protocol !== "https:" && base.protocol !== "http:") {
    throw new Error("Provider API URLs must use HTTP or HTTPS.");
  }
  base.username = "";
  base.password = "";
  base.search = "";
  base.hash = "";
  return base;
}

/** Probe common OpenAI-compatible model endpoints without leaking credentials. */
export async function discoverProviderModels(
  options: ModelDiscoveryOptions,
): Promise<DiscoveredProviderModels> {
  const base = normalizeProviderBaseUrl(options.baseUrl);
  if (
    base.protocol !== "https:"
    && !(
      base.protocol === "http:"
      && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)
    )
  ) {
    throw new Error(
      "Provider discovery requires HTTPS, except for local development endpoints.",
    );
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const normalizedBaseUrl = base.toString().replace(/\/$/, "");
  const vertex = vertexOpenAIBase(normalizedBaseUrl);
  const studio = normalizedBaseUrl === AI_STUDIO_OPENAI_BASE;
  const endpoint = studio
    ? new URL(AI_STUDIO_BASE + "/models?pageSize=1000")
    : vertex
    ? new URL("/v1beta1/publishers/google/models", base)
    : buildModelEndpoint(base, options.providerType);
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(1000, Math.min(30_000, options.timeoutMs ?? 8000)),
  );
  try {
    const headers = new Headers({ Accept: "application/json" });
    if (options.apiKey && (studio || vertex && /^(?:AQ\.|AIza)/.test(options.apiKey))) {
      headers.set("x-goog-api-key", options.apiKey);
    } else if (
      options.providerType === "anthropic-compatible" || options.providerType === "anthropic"
    ) {
      headers.set("anthropic-version", "2023-06-01");
      if (options.apiKey) headers.set("x-api-key", options.apiKey);
    } else if (options.apiKey) {
      headers.set("Authorization", `Bearer ${options.apiKey}`);
    }
    const response = await fetchImpl(endpoint, {
      method: "GET",
      headers,
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Model catalog returned HTTP ${response.status}.`);
    }
    const text = await readResponseTextWithinLimit(
      response,
      MAX_MODEL_RESPONSE_BYTES,
      "Model catalog response",
    );
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error("Model catalog did not return JSON.");
    }
    if (studio) json = studioEntries(json);
    if (vertex) {
      const publisher = z.object({
        publisherModels: z.array(z.object({ name: z.string() }).passthrough()).max(1000),
      }).parse(json);
      json = publisher.publisherModels.flatMap(({ name, ...fields }) => {
        const model = /^publishers\/google\/models\/(gemini-[\w.-]+)$/.exec(name)?.[1];
        return model && !/(?:embed|image|audio|tts|live|robotics|computer-use)/i.test(model)
          ? [{ ...fields, id: model }]
          : [];
      });
    }
    const parsed = ModelListSchema.safeParse(json);
    if (!parsed.success) {
      throw new Error("Model catalog returned an unsupported schema.");
    }
    const entries = Array.isArray(parsed.data)
      ? parsed.data
      : "data" in parsed.data
      ? parsed.data.data
      : parsed.data.models;
    const normalized = normalizeModelEntries(entries, "api", options.apiKey);
    const pendingModels: string[] = [];
    let hearthMedia: DiscoveredProviderModels["hearthMedia"];
    if (normalizedBaseUrl === HEARTH_BASE_URL) {
      const row = z.object({ id: z.string(), capabilities_pending: z.boolean().optional() })
        .passthrough();
      const accepted = new Set(normalized.models);
      const declared = z.object({ media: z.unknown() }).safeParse(json).data?.media;
      if (declared !== undefined) {
        const media = HearthMediaSchema.safeParse(declared).data;
        hearthMedia = {
          image: media?.image.filter(id => accepted.has(id)) ?? [],
          video: media?.video ?? [],
        };
      }
      for (const raw of entries) {
        const item = row.safeParse(raw).data;
        if (!item || !accepted.has(item.id)) continue;
        // Older gateways publish tariff-only IDs without an explicit pending flag.
        if (
          item.capabilities_pending || (item.owned_by === "relay"
            && item.context_length == null && item.input_modalities == null
            && item.supported_reasoning_efforts == null)
        ) pendingModels.push(item.id);
      }
    }
    if (normalized.models.length === 0) {
      throw new Error("Model catalog is empty.");
    }
    if (
      options.providerType === "openai-compatible"
      || options.providerType === "anthropic-compatible"
    ) {
      if (
        !normalized.models.some(model => {
          const kind = normalized.modelCapabilities[model]?.kind;
          return isChatModelKind(kind)
            || (options.providerType === "openai-compatible"
              && (kind === "image" || kind === "video"));
        })
      )
        throw new Error("Model catalog has no supported chat or generation models.");
    }
    if (options.providerType === "ollama") {
      await enrichOllamaCapabilities(
        base,
        normalized.models,
        normalized.modelCapabilities,
        fetchImpl,
        signal,
      );
    }
    return {
      baseUrl: normalizedBaseUrl,
      modelsEndpoint: endpoint.toString(),
      ...(pendingModels.length ? { pendingModels } : {}),
      ...(hearthMedia ? { hearthMedia } : {}),
      ...(response.headers.get("X-Hearth-Catalog") === "partial"
        ? { capabilitiesPending: true }
        : {}),
      ...normalized,
    };
  } catch (error: unknown) {
    const reason = error instanceof Error && error.name === "AbortError"
      ? "request timed out"
      : error instanceof Error
      ? error.message
      : "request failed";
    throw new Error(
      `Unable to read the exact model catalog ${endpoint.pathname}: ${reason}`,
    );
  } finally {
    clearTimeout(timeout);
  }
}

function buildModelEndpoint(
  base: URL,
  providerType?: ModelDiscoveryOptions["providerType"],
): URL {
  const normalizedPath = base.pathname.replace(/\/+$/, "");
  if (providerType === "ollama") {
    const endpoint = new URL(base);
    endpoint.pathname = `${normalizedPath || ""}/api/tags`;
    return endpoint;
  }
  if (normalizedPath.endsWith("/models")) {
    throw new Error(
      "Enter the API base URL before /models (for example https://host/v1).",
    );
  }
  const endpoint = new URL(base);
  // Match the /v1/chat/completions and /v1/messages paths used by compatible adapters.
  const compatible = providerType === "openai-compatible"
    || providerType === "anthropic-compatible" || providerType === "anthropic";
  const version = compatible && !normalizedPath.endsWith("/v1") ? "/v1" : "";
  endpoint.pathname = normalizedPath + version + "/models";
  return endpoint;
}

const OllamaShowSchema = z
  .object({
    capabilities: z.array(z.string().max(128)).max(64).optional(),
    model_info: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

async function enrichOllamaCapabilities(
  base: URL,
  models: string[],
  target: Record<string, DiscoveredModelCapabilities>,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<void> {
  const endpoint = new URL(base);
  endpoint.pathname = `${base.pathname.replace(/\/+$/, "") || ""}/api/show`;
  const batchSize = 4;
  for (let offset = 0; offset < models.length; offset += batchSize) {
    if (signal.aborted) break;
    const batch = models.slice(offset, offset + batchSize);
    await Promise.all(
      batch.map(async (model) => {
        try {
          const response = await fetchImpl(endpoint, {
            method: "POST",
            headers: new Headers({
              Accept: "application/json",
              "Content-Type": "application/json",
            }),
            body: JSON.stringify({ model, verbose: false }),
            redirect: "error",
            signal,
          });
          if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            return;
          }
          const text = await readResponseTextWithinLimit(
            response,
            MAX_MODEL_RESPONSE_BYTES,
            "Ollama model detail response",
          );
          const parsed = OllamaShowSchema.safeParse(JSON.parse(text));
          if (!parsed.success) return;
          const declared = new Set(
            (parsed.data.capabilities || []).map((value) => value.toLowerCase()),
          );
          const capabilities = target[model] || {};
          if (declared.has("embedding")) capabilities.kind = "embedding";
          else if (declared.has("completion")) capabilities.kind = "chat";
          if (declared.has("tools")) capabilities.toolCalls = true;
          if (declared.has("thinking")) capabilities.thinking = true;
          if (declared.has("vision")) {
            capabilities.vision = true;
            capabilities.inputModalities = ["text", "image"];
          }
          const contextLength = Object.entries(
            parsed.data.model_info || {},
          ).find(
            ([key, value]) => key.endsWith(".context_length") && isSafeTokenLimit(value),
          )?.[1];
          if (isSafeTokenLimit(contextLength)) {
            capabilities.maxContextTokens = contextLength;
          }
          target[model] = capabilities;
        } catch {
          // One unsupported or damaged model must not hide the remaining local catalog.
        }
      }),
    );
  }
}
