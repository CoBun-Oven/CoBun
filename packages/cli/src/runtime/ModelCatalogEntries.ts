import { z } from "zod";
import type { ModelCapabilities } from "@cobun-oven/model-providers";
import { catalogEfforts } from "./CatalogEfforts.js";
import { isChatModelKind } from "./ModelCatalog.js";

export type DiscoveredModelCapabilities = Partial<ModelCapabilities>;

const chatGPTModel = z.object({
  slug: z.string().regex(/^[\w.-]{1,256}$/),
  visibility: z.literal("list"),
});
const oauthModel = z.object({
  id: z.string().regex(/^[\w][\w.:/+@-]{0,255}$/),
  architecture: z.object({ output_modalities: z.array(z.string()).optional() }).optional(),
});
const apiId = z.string().trim().min(1).max(1024).refine(id => !/\p{Cc}/u.test(id));
type Source = "api" | "oauth" | "chatgpt";

function modelId(row: Record<string, unknown>, source: Source) {
  if (source === "chatgpt") return chatGPTModel.safeParse(row).data?.slug;
  if (source === "oauth") {
    const model = oauthModel.safeParse(row).data;
    const outputs = model?.architecture?.output_modalities;
    if (outputs && !outputs.some(value => value.toLowerCase() === "text")) return;
    return model?.id;
  }
  return apiId.safeParse(typeof row.id === "string" ? row.id : row.model).data;
}

/** Preserve exact IDs, first valid occurrence and provider visibility restrictions. */
export function normalizeModelEntries(
  entries: readonly unknown[],
  source: Source,
  credential?: string,
) {
  const models: string[] = [];
  const modelCapabilities: Record<string, DiscoveredModelCapabilities> = Object.create(null);
  for (const raw of entries) {
    const row = readRecord(raw);
    const id = modelId(row, source);
    if (
      !id || id === "__auto__" || Object.hasOwn(Object.prototype, id)
      || Object.hasOwn(modelCapabilities, id)
    ) continue;
    if (credential && id.includes(credential)) {
      if (source !== "api") continue;
      if (id === credential || credential.length >= 12) throw Error("Invalid catalog entry.");
    }
    const caps = readCatalogCapabilities(row);
    if (
      source !== "api"
      && (!isChatModelKind(caps.kind)
        || (caps.outputModalities && !caps.outputModalities.includes("text")))
    ) continue;
    modelCapabilities[id] = caps;
    models.push(id);
    if (models.length === 1000) break;
  }
  return { models, modelCapabilities };
}

const media = new Set(["text", "image", "audio", "video", "file", "pdf", "document", "embedding"]);
function modalities(...values: unknown[]) {
  const names = values.flatMap(value =>
    Array.isArray(value)
      ? value.map(item => typeof item === "string" ? item : readRecord(item).type)
      : [value]
  );
  return new Set([...collectStrings(names)].filter(item => media.has(item)));
}

/** Keep only validated capability fields, using the same vocabulary for API and OAuth. */
export function readCatalogCapabilities(raw: unknown): DiscoveredModelCapabilities {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entry = readRecord(raw);
  const top = readRecord(entry.top_provider);
  const declared = readRecord(entry.capabilities);
  // Aggregators may route to several backends. Prefer model-wide declarations,
  // otherwise use the smallest reported live limit and only common features.
  const routes = Array.isArray(entry.providers)
    ? entry.providers.map(readRecord).filter(r => r.status === "live")
    : [];
  const minimum = (name: string) => {
    const limits = routes.map(r => r[name]).filter(isSafeTokenLimit);
    return limits.length ? limits.reduce((a, b) => Math.min(a, b)) : undefined;
  };
  const commonFlag = (name: string) => {
    if (!routes.length) return;
    if (routes.every(r => r[name] === true)) return true;
    if (routes.some(r => r[name] === false)) return false;
    return;
  };
  const capabilities: DiscoveredModelCapabilities = {};
  const formats = collectStrings(
    entry.api_formats,
    entry.apiFormats,
    declared.api_formats,
    declared.apiFormats,
    entry.supported_endpoints,
  );
  const supported = new Set(
    [...formats].map(value =>
      value.replace(/^\/?(?:v1\/)?/, "").replace("chat/completions", "chat-completions")
    ),
  );
  const protocols = (["chat-completions", "responses", "anthropic"] as const).filter(format =>
    supported.has(format)
  );
  if (protocols.length) capabilities.apiFormats = protocols;
  const maxContextTokens = [
    entry.context_length,
    entry.context_window,
    entry.max_context_tokens,
    entry.contextWindow,
    entry.maxContextTokens,
    declared.context_length,
    declared.maxContextTokens,
    top.context_length,
    minimum("context_length"),
    readRecord(entry.details).context_length,
  ].find(isSafeTokenLimit);
  const input = [
    entry.max_input_tokens,
    entry.input_token_limit,
    entry.inputTokenLimit,
    entry.maxInputTokens,
    declared.max_input_tokens,
    declared.maxInputTokens,
  ].find(isSafeTokenLimit);
  if (input) capabilities.maxInputTokens = input;
  const percent = entry.effective_context_window_percent;
  if (typeof percent === "number" && percent >= 50 && percent <= 100)
    capabilities.effectiveContextWindowPercent = percent / 100;
  const maxOutputTokens = [
    entry.max_output_tokens,
    entry.max_completion_tokens,
    entry.output_token_limit,
    entry.outputTokenLimit,
    entry.maxOutputTokens,
    declared.max_output_tokens,
    declared.maxOutputTokens,
    top.max_completion_tokens,
    minimum("max_completion_tokens"),
    entry.max_tokens,
  ].find(isSafeTokenLimit);
  if (maxContextTokens) capabilities.maxContextTokens = maxContextTokens;
  if (maxOutputTokens) capabilities.maxOutputTokens = maxOutputTokens;

  const architecture = readRecord(entry.architecture);
  const inputModalities = modalities(
    entry.input_modalities,
    entry.inputModalities,
    declared.input_modalities,
    declared.inputModalities,
    architecture.input_modalities,
    entry.modalities,
    architecture.modalities,
    readRecord(entry.modalities).input,
  );
  const outputModalities = modalities(
    entry.output_modalities,
    entry.outputModalities,
    declared.output_modalities,
    declared.outputModalities,
    architecture.output_modalities,
    readRecord(entry.modalities).output,
  );
  if (inputModalities.size > 0) {
    capabilities.inputModalities = [...inputModalities];
  }
  if (outputModalities.size > 0) {
    capabilities.outputModalities = [...outputModalities];
  }
  if (inputModalities.size) capabilities.vision = inputModalities.has("image");

  const parameters = collectStrings(entry.supported_parameters);
  if (!parameters.size && routes.length) {
    const sets = routes.map(r => collectStrings(r.supported_parameters));
    for (const key of sets[0]) if (sets.every(set => set.has(key))) parameters.add(key);
  }
  if (parameters.has("prompt_cache_key")) capabilities.promptCacheKey = true;
  const tools = commonFlag("supports_tools");
  const structured = commonFlag("supports_structured_output");
  if (tools !== undefined) capabilities.toolCalls = tools;
  if (structured !== undefined) capabilities.jsonMode = structured;
  if (
    parameters.has("tools")
    || parameters.has("tool_choice")
    || parameters.has("function_calling")
  ) {
    capabilities.toolCalls = true;
  }
  if (
    parameters.has("reasoning")
    || parameters.has("reasoning_effort")
    || parameters.has("thinking")
  ) {
    capabilities.thinking = true;
  }
  if (parameters.has("response_format") || parameters.has("json_schema")) {
    capabilities.jsonMode = true;
  }
  if (parameters.has("web_search_options") || parameters.has("web_search"))
    capabilities.webSearch = true;
  if (parameters.has("structured_outputs")) capabilities.jsonMode = true;
  const reasoning = readRecord(entry.reasoning);
  if (reasoning.mandatory === true || typeof reasoning.default_enabled === "boolean")
    capabilities.thinking = true;
  for (
    const [key, field] of [
      ["streaming", "streaming"],
      ["vision", "vision"],
      ["image_input", "vision"],
      ["thinking", "thinking"],
      ["reasoning", "thinking"],
      ["tool_calls", "toolCalls"],
      ["supports_tools", "toolCalls"],
      ["supports_structured_output", "jsonMode"],
      ["parallel_tool_calls", "parallelToolCalls"],
      ["tools", "toolCalls"],
      ["structured_outputs", "jsonMode"],
      ["web_search", "webSearch"],
      ["prompt_caching", "promptCaching"],
      ["prompt_cache_key", "promptCacheKey"],
    ] as const
  ) {
    const value = declared[key] ?? declared[field] ?? entry[key] ?? entry[field];
    const flag = typeof value === "boolean" ? value : readRecord(value).supported;
    if (typeof flag === "boolean") capabilities[field] = flag;
  }
  const efforts = catalogEfforts(entry);
  if (capabilities.thinking === false) capabilities.reasoningEfforts = [];
  else if (efforts) {
    capabilities.reasoningEfforts = efforts;
    if (efforts.length) capabilities.thinking = true;
  }
  capabilities.kind = classifyModelKind(
    entry,
    declared,
    inputModalities,
    outputModalities,
    parameters,
  );
  return capabilities;
}

function classifyModelKind(
  entry: Record<string, unknown>,
  declared: Record<string, unknown>,
  inputModalities: Set<string>,
  outputModalities: Set<string>,
  parameters: Set<string>,
): NonNullable<DiscoveredModelCapabilities["kind"]> {
  const descriptors = collectStrings(
    entry.type,
    entry.kind,
    entry.task,
    entry.endpoint,
    declared.type,
    declared.kind,
    declared.task,
  );
  const hasDescriptor = (...values: string[]) => values.some((value) => descriptors.has(value));

  if (hasDescriptor("embedding", "embeddings", "feature-extraction")) {
    return "embedding";
  }
  if (hasDescriptor("rerank", "reranking")) return "rerank";
  if (hasDescriptor("search", "web-search")) return "search";
  if (hasDescriptor("video", "video-generation", "text-to-video")) {
    return "video";
  }
  if (
    hasDescriptor(
      "audio",
      "speech",
      "text-to-speech",
      "transcription",
      "speech-to-text",
    )
  ) {
    return "audio";
  }
  if (hasDescriptor("image", "image-generation", "text-to-image")) {
    return "image";
  }
  if (
    hasDescriptor(
      "chat",
      "chat-completion",
      "chat.completions",
      "completion",
      "text-generation",
    )
  ) {
    return "chat";
  }

  if (outputModalities.has("embedding")) return "embedding";
  if (outputModalities.has("video") && !outputModalities.has("text")) {
    return "video";
  }
  if (outputModalities.has("audio") && !outputModalities.has("text")) {
    return "audio";
  }
  if (outputModalities.has("image") && !outputModalities.has("text")) {
    return "image";
  }
  if (
    outputModalities.has("text")
    || parameters.has("messages")
    || parameters.has("tools")
    || inputModalities.has("text")
  ) {
    return "chat";
  }
  return "unknown";
}

export function isSafeTokenLimit(value: unknown): value is number {
  return (
    typeof value === "number"
    && Number.isInteger(value)
    && value > 0
    && value <= 10_000_000
  );
}

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function collectStrings(...values: unknown[]): Set<string> {
  const result = new Set<string>();
  for (const value of values) {
    if (typeof value === "string") result.add(value.toLowerCase());
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") result.add(item.toLowerCase());
      }
    }
  }
  return result;
}
