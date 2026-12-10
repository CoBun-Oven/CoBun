import { deepSeekImageFileId } from "../deepseek/DeepSeekImageFiles.js";
import {
  ModelProvider,
  ModelChatInput,
  ModelEvent,
  ModelCapabilities,
  ProviderRuntimeOptions,
} from "../types.js";
import {
  zodToJsonSchema,
  fetchWithRetry,
  modelFinishReasonError,
  normalizeProviderFetchError,
  normalizeProviderStreamError,
  mergeSafeProviderHeaders,
  providerHttpError,
  readProviderErrorText,
  readProviderJsonResponse,
  sanitizeProviderError,
  sanitizeProviderErrorText,
  toError,
} from "../utils.js";
import { z } from "zod";
import {
  MAX_TOOL_ARGUMENT_CHARS,
  parseJsonObjectToolArguments,
  validateCompleteToolCallBatch,
} from "../ToolArguments.js";
import {
  DEEPSEEK_V4_CONTEXT_TOKENS,
  DEEPSEEK_V4_EFFECTIVE_CONTEXT_PERCENT,
  DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
  getDeepSeekReasoningEffort,
  isOfficialDeepSeekApi,
} from "../deepseek/DeepSeekV4.js";
import { canonicalizeModelChatInput, validateDeepSeekUserId } from "../request/CanonicalRequest.js";
import { resolveDeepSeekModelProfile } from "../ModelAdaptation.js";
import { ProviderSseParser } from "../transport/ProviderSseParser.js";
import { ProviderConnectionPreheater } from "../transport/ProviderConnectionPreheater.js";

import {
  serializeDeepSeekRequest,
  applyDeepSeekSamplingPolicy,
  validateDeepSeekToolHistory,
} from "../deepseek/DeepSeekRequestPolicy.js";

const ProviderTokenCountSchema = z
  .number()
  .int()
  .nonnegative()
  .max(1_000_000_000);
const ProviderCollectionIndexSchema = z
  .number()
  .int()
  .nonnegative()
  .max(1_000_000);

const AnthropicUsageSchema = z
  .object({
    input_tokens: ProviderTokenCountSchema.optional(),
    output_tokens: ProviderTokenCountSchema.optional(),
    cache_read_input_tokens: ProviderTokenCountSchema.optional(),
    cache_creation_input_tokens: ProviderTokenCountSchema.optional(),
  })
  .passthrough();

const AnthropicErrorSchema = z
  .object({
    message: z.string(),
    type: z.string().optional(),
  })
  .passthrough();

const AnthropicContentBlockSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("text"),
      text: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("thinking"),
      thinking: z.string(),
      signature: z.string().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("redacted_thinking"),
      data: z.string().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("server_tool_use"),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("web_search_tool_result"),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("tool_use"),
      id: z.string().min(1),
      name: z.string().min(1),
      input: z.record(z.string(), z.unknown()),
    })
    .passthrough(),
]);

const AnthropicMessageResponseSchema = z
  .object({
    id: z.string().optional(),
    model: z.string().optional(),
    content: z.array(AnthropicContentBlockSchema).max(10_000),
    usage: AnthropicUsageSchema.optional(),
    stop_reason: z.string().nullable().optional(),
  })
  .passthrough();

interface AnthropicCacheControl {
  cache_control?: { type: "ephemeral" };
}

type AnthropicRequestContentBlock =
  & AnthropicCacheControl
  & (
    | { type: "text"; text: string }
    | {
      type: "image";
      source:
        | { type: "file"; file_id: string }
        | {
          type: "base64";
          media_type: string;
          data: string;
        };
    }
    | {
      type: "tool_use";
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
    | {
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error?: boolean;
    }
    | {
      type: "thinking";
      thinking: string;
      signature?: string;
    }
  );

interface AnthropicRequestMessage {
  role: "user" | "assistant";
  content: AnthropicRequestContentBlock[];
}

interface AnthropicSystemBlock extends AnthropicCacheControl {
  type: "text";
  text: string;
}

interface AnthropicToolDefinition extends AnthropicCacheControl {
  name: string;
  description: string;
  input_schema: unknown;
}

function attachCacheControlToMessage(message: AnthropicRequestMessage): boolean {
  for (let index = message.content.length - 1; index >= 0; index--) {
    const block = message.content[index];
    if (block.type !== "thinking") {
      block.cache_control = { type: "ephemeral" as const };
      return true;
    }
  }
  return false;
}

interface AnthropicRequestBody {
  [key: string]: unknown;
  model: string;
  messages: AnthropicRequestMessage[];
  max_tokens: number;
  system?: AnthropicSystemBlock[];
  stream: boolean;
  metadata?: { user_id: string };
  tools?: AnthropicToolDefinition[];
  thinking?: { type: string; budget_tokens?: number; display?: string };
  output_config?: { effort?: string; [key: string]: unknown };
  temperature?: number;
  stop_sequences?: string[];
  tool_choice?:
    | { type: "none" }
    | { type: "auto" }
    | { type: "any" }
    | { type: "tool"; name: string };
}

const AnthropicStreamEventSchema = z
  .object({
    type: z.string(),
    index: ProviderCollectionIndexSchema.optional(),
    message: z
      .object({
        id: z.string().optional(),
        model: z.string().optional(),
        usage: AnthropicUsageSchema.optional(),
      })
      .passthrough()
      .optional(),
    content_block: AnthropicContentBlockSchema.optional(),
    delta: z
      .object({
        type: z.string().optional(),
        text: z.string().optional(),
        thinking: z.string().optional(),
        signature: z.string().optional(),
        partial_json: z.string().optional(),
        stop_reason: z.string().nullable().optional(),
      })
      .passthrough()
      .optional(),
    usage: AnthropicUsageSchema.optional(),
    error: AnthropicErrorSchema.optional(),
  })
  .passthrough();
const MAX_STREAM_FRAME_CHARS = 4 * 1024 * 1024;
const MAX_STREAM_TOTAL_CHARS = 64 * 1024 * 1024;
const MAX_STREAM_TOOL_CALLS = 1000;

function validateToolStopReason(
  stopReason: string | null | undefined,
  toolCallCount: number,
): void {
  if (stopReason === "tool_use" && toolCallCount === 0) {
    throw new Error(
      "Anthropic reported a tool-use stop without returning a tool call.",
    );
  }
  if (toolCallCount > 0 && stopReason !== "tool_use") {
    throw new Error(
      "Anthropic returned a tool call without the tool_use stop reason.",
    );
  }
}

function normalizeAnthropicMaxTokens(
  value: number | undefined,
  fallback: number,
): number {
  const candidate = value ?? fallback;
  if (!Number.isFinite(candidate)) {
    throw new Error("Anthropic maxTokens must be a finite number.");
  }
  const rounded = Math.floor(candidate);
  return Math.max(1, rounded);
}

function toAnthropicContentBlock(
  block: ModelChatInput["messages"][number]["content"][number],
): AnthropicRequestContentBlock {
  switch (block.type) {
    case "text":
      return { type: "text", text: block.text };
    case "image":
      return {
        type: "image",
        source: deepSeekImageFileId(block)
          ? { type: "file", file_id: deepSeekImageFileId(block)! }
          : {
            type: "base64",
            media_type: block.mediaType,
            data: block.data,
          },
      };
    case "tool_call":
      return {
        type: "tool_use",
        id: block.toolCall.id,
        name: block.toolCall.name,
        input: parseJsonObjectToolArguments(block.toolCall.arguments, {
          oversized: "Anthropic-compatible tool arguments exceed the safe size limit.",
          malformed: "Anthropic-compatible tool arguments contain malformed JSON.",
          invalid: "Anthropic-compatible tool arguments must be a JSON object.",
        }),
      };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: block.toolResult.toolCallId,
        content: block.toolResult.content,
        ...(block.toolResult.isError === undefined
          ? {}
          : { is_error: block.toolResult.isError }),
      };
    case "thinking":
      return {
        type: "thinking",
        thinking: block.text,
        ...(block.signature ? { signature: block.signature } : {}),
      };
  }
}

export class AnthropicCompatibleProvider implements ModelProvider {
  private readonly connectionPreheater: ProviderConnectionPreheater;
  id = "anthropic-compatible";
  type: ModelProvider["type"] = "anthropic-compatible";
  capabilities = {
    streaming: true,
    toolCalls: true,
    jsonMode: true,
    thinking: true,
    vision: false,
    promptCaching: true,
  };

  constructor(
    private apiKey?: string,
    private baseUrl = "https://api.anthropic.com",
    private options: ProviderRuntimeOptions = {},
  ) {
    this.connectionPreheater = new ProviderConnectionPreheater(
      baseUrl,
      options.disablePreheat,
    );
    if (options.id) {
      this.id = options.id;
    }
  }

  private isConfiguredDeepSeekDialect(): boolean {
    return this.options.anthropicDialect === "deepseek";
  }

  private isOfficialDeepSeekEndpoint(): boolean {
    return (
      this.isConfiguredDeepSeekDialect() && isOfficialDeepSeekApi(this.baseUrl)
    );
  }

  public initialize(): Promise<void> {
    return this.connectionPreheater.initialize();
  }

  private getDefaultApiKeyEnv(): string {
    if (this.options.apiKeyEnv) {
      return this.options.apiKeyEnv;
    }
    return "ANTHROPIC_API_KEY";
  }

  private resolveApiKey(): string | undefined {
    return (
      this.options.apiKeyResolver?.()
      || this.apiKey
      || (this.options.apiKeyEnv
        ? process.env[this.options.apiKeyEnv]
        : undefined)
      || process.env[this.getDefaultApiKeyEnv()]
    );
  }

  private getEndpointUrl(path: string): string {
    const base = this.baseUrl.endsWith("/")
      ? this.baseUrl.slice(0, -1)
      : this.baseUrl;
    if (base.endsWith("/v1") && path.startsWith("/v1/")) {
      return `${base}${path.substring(3)}`;
    }
    return `${base}${path}`;
  }

  private buildJsonHeaders(key: string): Record<string, string> {
    const authHeader = this.options.apiKeyHeader || "x-api-key";
    const prefix = this.options.apiKeyPrefix ?? "";
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "anthropic-version": "2023-06-01",
      "User-Agent": "CoBun",
      [authHeader]: prefix
        ? `${prefix}${prefix.endsWith(" ") ? "" : " "}${key}`
        : key,
    };
    return mergeSafeProviderHeaders(headers, this.options.headers, [
      authHeader,
      "x-api-key",
    ]);
  }

  private getModelCapabilityOverride(
    model: string,
  ): Partial<ModelCapabilities> | undefined {
    const overrides = this.options.modelCapabilities || {};
    const normalizedModel = model.toLowerCase();
    for (const [pattern, caps] of Object.entries(overrides)) {
      const normalizedPattern = pattern.toLowerCase();
      if (normalizedPattern === normalizedModel) {
        return caps;
      }
      if (
        normalizedPattern.includes("*")
        && this.matchesWildcard(normalizedModel, normalizedPattern)
      ) {
        return caps;
      }
    }
    return undefined;
  }

  private matchesWildcard(value: string, pattern: string): boolean {
    const escaped = pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${escaped}$`).test(value);
  }

  private supportsAdaptiveThinking(model: string): boolean {
    const lowercase = model.toLowerCase();
    return (
      lowercase.includes("claude-fable-5")
      || lowercase.includes("claude-mythos-5")
      || lowercase.includes("claude-mythos-preview")
      || lowercase.includes("claude-opus-4-8")
      || lowercase.includes("claude-opus-4-7")
      || lowercase.includes("claude-opus-4-6")
      || lowercase.includes("claude-sonnet-4-6")
    );
  }

  private getAdaptiveThinkingEffort(budgetTokens = 4096): string {
    if (budgetTokens >= 8192) return "max";
    if (budgetTokens >= 4096) return "high";
    if (budgetTokens >= 1500) return "medium";
    return "low";
  }

  public getModelCapabilities(model: string): ModelCapabilities {
    const profile = resolveDeepSeekModelProfile(model);
    if (profile) {
      if (
        this.isOfficialDeepSeekEndpoint()
        && (profile.legacyAlias || !profile.officialRequestModel)
      ) {
        return {
          streaming: true,
          toolCalls: false,
          jsonMode: false,
          thinking: false,
          vision: false,
          promptCaching: false,
          apiFormats: ["anthropic"],
        };
      }
      return {
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: true,
        vision: profile.vision,
        promptCaching: true,
        maxContextTokens: DEEPSEEK_V4_CONTEXT_TOKENS,
        maxOutputTokens: DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
        apiFormats: ["anthropic"],
        reasoningEfforts: [...profile.reasoningEfforts],
        parallelToolCalls: true,
        modelVersion: profile.modelVersion,
        effectiveContextWindowPercent: DEEPSEEK_V4_EFFECTIVE_CONTEXT_PERCENT,
        ...(this.options.capabilities || {}),
        ...(this.getModelCapabilityOverride(model) || {}),
      };
    }
    const lowercase = model.toLowerCase();
    const isClaude = lowercase.includes("claude");
    const inferred: ModelCapabilities = {
      streaming: true,
      toolCalls: true,
      jsonMode: true,
      thinking: this.supportsAdaptiveThinking(model)
        || lowercase.includes("thinking")
        || lowercase.includes("sonnet-3-7")
        || lowercase.includes("sonnet-4")
        || lowercase.includes("opus-4"),
      vision: isClaude,
      promptCaching: true,
    };
    return {
      ...inferred,
      ...(this.options.capabilities || {}),
      ...(this.getModelCapabilityOverride(model) || {}),
    };
  }

  async *chat(input: ModelChatInput): AsyncIterable<ModelEvent> {
    try {
      input = canonicalizeModelChatInput(input);
    } catch (error: unknown) {
      yield { type: "error", error: toError(error) };
      return;
    }
    if (this.options.totalTimeoutMs) {
      const totalSignal = AbortSignal.timeout(this.options.totalTimeoutMs);
      input = {
        ...input,
        abortSignal: input.abortSignal
          ? AbortSignal.any([input.abortSignal, totalSignal])
          : totalSignal,
      };
    }
    const key = this.resolveApiKey();
    if (!key) {
      const keyEnv = this.getDefaultApiKeyEnv();
      yield {
        type: "error",
        error: new Error(
          `API key missing for ${this.id} provider. Please set ${keyEnv}.`,
        ),
      };
      return;
    }

    const capabilities = this.getModelCapabilities(input.model);
    const deepSeekProfile = resolveDeepSeekModelProfile(input.model);
    const deepSeekSemantics = deepSeekProfile !== undefined;
    if (
      (this.isConfiguredDeepSeekDialect() && !deepSeekProfile)
      || (this.isOfficialDeepSeekEndpoint()
        && deepSeekProfile !== undefined
        && (deepSeekProfile.legacyAlias || !deepSeekProfile.officialRequestModel))
    ) {
      yield {
        type: "error",
        error: new Error(
          "Unsupported or retired model for the official DeepSeek Anthropic API. Set your model to deepseek-flash or deepseek-v4-pro.",
        ),
      };
      return;
    }

    const requestExtraBody = { ...(this.options.extraBody ?? {}) };
    let anthropicMessages: AnthropicRequestMessage[];
    let tools: AnthropicToolDefinition[] | undefined;
    let maxTokens: number;
    try {
      if (deepSeekSemantics && deepSeekProfile) {
        validateDeepSeekUserId(input.userId);
        validateDeepSeekToolHistory(input.messages);
        const enabled = capabilities.thinking
          && (input.thinking?.enabled ?? deepSeekProfile.optimizedThinkingDefault);
        applyDeepSeekSamplingPolicy(
          requestExtraBody,
          enabled,
          deepSeekProfile.lane,
        );
      }
      for (const message of input.messages) {
        if (
          deepSeekSemantics
          && !capabilities.vision
          && message.content.some((block) => block.type === "image")
        ) {
          throw new Error(
            "The selected DeepSeek model does not accept image input. Switch to a vision-capable model or remove the attachment.",
          );
        }
        const hasToolCall = message.content.some(
          (block) => block.type === "tool_call",
        );
        const hasToolResult = message.content.some(
          (block) => block.type === "tool_result",
        );
        if (hasToolCall && message.role !== "assistant") {
          throw new Error(
            "Tool-call content is only valid in assistant messages.",
          );
        }
        if (hasToolResult && message.role !== "tool") {
          throw new Error("Tool results must use the tool message role.");
        }
        if (message.role === "tool" && !hasToolResult) {
          throw new Error(
            "A tool-role message must contain at least one tool result.",
          );
        }
      }
      anthropicMessages = input.messages
        .filter((message) => message.role !== "system")
        .map((message): AnthropicRequestMessage => ({
          role: message.role === "assistant" ? "assistant" : "user",
          content: message.content
            .filter(
              (block) =>
                !deepSeekSemantics
                || block.type !== "text"
                || block.text.length > 0,
            )
            .map(toAnthropicContentBlock),
        }))
        .filter((message) => !deepSeekSemantics || message.content.length > 0);
      tools = capabilities.toolCalls
        ? input.tools?.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.inputJsonSchema ?? zodToJsonSchema(tool.inputSchema),
        }))
        : undefined;
      maxTokens = Math.min(
        normalizeAnthropicMaxTokens(input.maxTokens, 16384),
        deepSeekSemantics
          ? DEEPSEEK_V4_MAX_OUTPUT_TOKENS
          : Number.MAX_SAFE_INTEGER,
      );
    } catch (error: unknown) {
      yield { type: "error", error: toError(error) };
      return;
    }

    // Extract system prompt
    const systemPrompt = input.system
      || input.messages
        .find((m) => m.role === "system")
        ?.content.filter((b) => b.type === "text")
        .map((b) => (b.type === "text" ? b.text : ""))
        .join("\n");

    // Split system prompt at CoBun's volatile marker for optimal cache breakpoints.
    // Layer 1 (stable prefix): core rules + tool schemas + repo map → cached across turns
    // Layer 2 (dynamic suffix): RAG context + file excerpts → changes per turn
    const cacheBoundaryMarkers = [
      "\n<!-- VOLATILE_CONTEXT -->",
      "\n<!-- CACHE_BOUNDARY -->",
    ];
    const cacheBoundary = systemPrompt
      ? cacheBoundaryMarkers.find((marker) => systemPrompt.includes(marker))
      : undefined;
    let systemParam: AnthropicSystemBlock[] | undefined;

    const cachingEnabled = this.getModelCapabilities(input.model).promptCaching;
    const cacheTag = cachingEnabled ? { cache_control: { type: "ephemeral" as const } } : {};
    if (systemPrompt && cacheBoundary) {
      const splitIdx = systemPrompt.indexOf(cacheBoundary);
      const stablePrefix = systemPrompt.substring(0, splitIdx);
      const dynamicSuffix = systemPrompt.substring(
        splitIdx + cacheBoundary.length,
      );
      const blocks: AnthropicSystemBlock[] = [];
      if (stablePrefix) blocks.push({ type: "text" as const, text: stablePrefix, ...cacheTag });
      if (dynamicSuffix) blocks.push({ type: "text" as const, text: dynamicSuffix, ...cacheTag });
      if (blocks.length > 0) systemParam = blocks;
    } else if (systemPrompt) {
      systemParam = [{ type: "text" as const, text: systemPrompt, ...cacheTag }];
    }

    let breakpointsUsed = systemParam
      ? systemParam.filter((block) => Boolean(block.cache_control)).length
      : 0;

    if (cachingEnabled && tools && tools.length > 0 && breakpointsUsed < 4) {
      tools[tools.length - 1].cache_control = { type: "ephemeral" as const };
      breakpointsUsed++;
    }

    if (cachingEnabled && anthropicMessages.length > 0) {
      const remaining = Math.max(0, 4 - breakpointsUsed);
      if (remaining >= 2 && anthropicMessages.length >= 2) {
        attachCacheControlToMessage(anthropicMessages[anthropicMessages.length - 2]);
      }
      if (remaining >= 1) {
        attachCacheControlToMessage(anthropicMessages[anthropicMessages.length - 1]);
      }
    }

    const body: AnthropicRequestBody = {
      ...requestExtraBody,
      model: this.isOfficialDeepSeekEndpoint() && deepSeekProfile
        ? deepSeekProfile.canonicalModel
        : input.model,
      messages: anthropicMessages,
      max_tokens: maxTokens,
      system: systemParam,
      stream: input.stream !== false && capabilities.streaming,
    };

    if (input.userId) {
      body.metadata = { user_id: input.userId };
    } else {
      delete body.metadata;
    }

    if (tools && tools.length > 0) {
      body.tools = tools;
      if (input.toolChoice && typeof input.toolChoice === "object") {
        body.tool_choice = { type: "tool", name: input.toolChoice.name };
      } else if (input.toolChoice === "required") {
        body.tool_choice = { type: "any" };
      } else if (input.toolChoice) {
        body.tool_choice = { type: input.toolChoice };
      }
    } else {
      delete body.tools;
      delete body.tool_choice;
    }

    if (input.stopSequences?.length) {
      body.stop_sequences = [...input.stopSequences];
    } else {
      delete body.stop_sequences;
    }

    if (deepSeekProfile) {
      const thinkingEnabled = capabilities.thinking
        && (input.thinking?.enabled ?? deepSeekProfile.optimizedThinkingDefault);
      body.thinking = { type: thinkingEnabled ? "enabled" : "disabled" };
      if (thinkingEnabled) {
        body.output_config = {
          effort: getDeepSeekReasoningEffort(
            input.thinking?.budgetTokens,
            input.thinking?.effort,
          ),
        };
        delete body.temperature;
      } else {
        delete body.output_config;
        if (input.temperature !== undefined)
          body.temperature = input.temperature;
        else delete body.temperature;
      }
      for (const tool of body.tools ?? []) delete tool.cache_control;
      for (const block of body.system ?? []) delete block.cache_control;
      for (const message of body.messages) {
        for (const block of message.content) delete block.cache_control;
      }
    } else if (input.thinking?.enabled) {
      if (this.supportsAdaptiveThinking(input.model)) {
        body.thinking = {
          type: "adaptive",
          display: "summarized",
        };
        body.output_config = {
          ...(body.output_config || {}),
          effort: this.getAdaptiveThinkingEffort(input.thinking.budgetTokens),
        };
      } else {
        const effectiveMax = typeof body.max_tokens === "number" ? body.max_tokens : 4096;
        if (effectiveMax > 1024) {
          const requested = Math.max(1024, input.thinking.budgetTokens || 1024);
          body.thinking = {
            type: "enabled",
            budget_tokens: Math.min(requested, effectiveMax - 1),
          };
          body.temperature = 1.0;
        }
      }
    }
    const chatController = new AbortController();
    const chatSignal = input.abortSignal
      ? AbortSignal.any([chatController.signal, input.abortSignal])
      : chatController.signal;

    if (input.abortSignal) {
      if (input.abortSignal.aborted) {
        yield {
          type: "error",
          error: sanitizeProviderError(
            input.abortSignal.reason
              ?? new DOMException("The user aborted a request.", "AbortError"),
            [key],
          ),
        };
        return;
      }
    }

    let response: Response;
    try {
      response = await fetchWithRetry(
        this.getEndpointUrl("/v1/messages"),
        {
          method: "POST",
          headers: {
            ...this.buildJsonHeaders(key),
            ...(deepSeekSemantics
                && input.messages.some((message) =>
                  message.content.some((block) => deepSeekImageFileId(block))
                )
              ? { "anthropic-beta": "files-api-2025-04-14" }
              : {}),
            Accept: body.stream ? "text/event-stream" : "application/json",
          },
          body: deepSeekSemantics
            ? serializeDeepSeekRequest(body)
            : JSON.stringify(body),
          signal: chatSignal,
          timeout: this.options.requestTimeoutMs,
        },
        Math.max(
          0,
          Math.min(
            5,
            input.retryBudget
              ?? this.options.maxRetries
              ?? (this.isOfficialDeepSeekEndpoint() ? 0 : 2),
          ),
        ),
      );
    } catch (error: unknown) {
      yield {
        type: "error",
        error: normalizeProviderFetchError(error, [key], Boolean(input.abortSignal?.aborted)),
      };
      return;
    }

    if (!response.ok) {
      const errText = await readProviderErrorText(response);
      yield {
        type: "error",
        error: providerHttpError(
          deepSeekSemantics ? "DeepSeek Anthropic" : "Anthropic-compatible",
          response.status,
          errText,
          [key],
          {
            retryAfter: response.headers.get("retry-after"),
            requestId: response.headers.get("x-request-id")
              ?? response.headers.get("x-deepseek-request-id")
              ?? undefined,
          },
        ),
      };
      return;
    }

    if (!body.stream) {
      let data: z.infer<typeof AnthropicMessageResponseSchema>;
      try {
        data = AnthropicMessageResponseSchema.parse(
          await readProviderJsonResponse(response),
        );
      } catch (error: unknown) {
        yield {
          type: "error",
          error: new Error(
            `Invalid Anthropic-compatible response: ${
              sanitizeProviderErrorText(toError(error).message, [key])
            }`,
          ),
        };
        return;
      }
      if (deepSeekProfile) {
        yield {
          type: "response_metadata",
          requestedModel: input.model,
          resolvedModel: data.model,
          providerRequestId: data.id
            || response.headers.get("x-request-id")
            || response.headers.get("x-deepseek-request-id")
            || undefined,
          apiFormat: "anthropic",
          modelVersion: deepSeekProfile.modelVersion,
          reasoningEffort: input.thinking?.enabled === false
            ? "none"
            : getDeepSeekReasoningEffort(
              input.thinking?.budgetTokens,
              input.thinking?.effort,
            ),
          endpointKind: this.isOfficialDeepSeekEndpoint()
            ? "official"
            : "gateway",
        };
      }
      const settledError = modelFinishReasonError(data.stop_reason);
      try {
        if (!settledError)
          validateToolStopReason(
            data.stop_reason,
            data.content.filter((block) => block.type === "tool_use").length,
          );
      } catch (error: unknown) {
        yield { type: "error", error: toError(error) };
        return;
      }
      const settledCalls = data.content.flatMap((block) =>
        block.type === "tool_use"
          ? [
            {
              id: block.id,
              name: block.name,
              arguments: JSON.stringify(block.input),
            },
          ]
          : []
      );
      try {
        if (!settledError) validateCompleteToolCallBatch(settledCalls);
      } catch (error: unknown) {
        yield { type: "error", error: sanitizeProviderError(error, [key]) };
        return;
      }
      for (const block of data.content) {
        if (block.type === "text") {
          yield { type: "text_delta", text: block.text };
        } else if (block.type === "thinking") {
          yield {
            type: "thinking_delta",
            text: block.thinking,
            ...(block.signature ? { signature: block.signature } : {}),
          };
        } else if (
          block.type === "tool_use"
          && !settledError
          && data.stop_reason
        ) {
          yield {
            type: "tool_call",
            toolCall: {
              id: block.id,
              name: block.name,
              arguments: JSON.stringify(block.input),
            },
          };
        }
      }
      const uncachedInput = data.usage?.input_tokens ?? 0;
      const nonStreamOut = data.usage?.output_tokens ?? 0;
      const nonStreamCacheRead = data.usage?.cache_read_input_tokens ?? 0;
      const nonStreamCacheWrite = data.usage?.cache_creation_input_tokens ?? 0;
      const normalizedInput = deepSeekSemantics
        ? uncachedInput
        : uncachedInput + nonStreamCacheRead + nonStreamCacheWrite;
      yield {
        type: "usage",
        usage: {
          inputTokens: normalizedInput,
          outputTokens: nonStreamOut,
          cacheReadTokens: nonStreamCacheRead,
          cacheWriteTokens: nonStreamCacheWrite,
          cacheMissTokens: deepSeekSemantics
            ? Math.max(0, uncachedInput - nonStreamCacheRead - nonStreamCacheWrite)
            : uncachedInput,
          totalTokens: normalizedInput + nonStreamOut,
        },
      };
      const finishError = !data.stop_reason
        ? new Error("Anthropic response did not include a stop reason.")
        : modelFinishReasonError(data.stop_reason);
      if (finishError) {
        yield {
          type: "error",
          error: normalizeProviderStreamError(
            finishError,
            [key],
            data.content.some((block) => block.type !== "tool_use"),
          ),
        };
      } else {
        yield { type: "done" };
      }
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      yield {
        type: "error",
        error: new Error("Response body is not readable"),
      };
      return;
    }

    const decoder = new TextDecoder();
    let buffer = "";
    const sseParser = deepSeekSemantics ? new ProviderSseParser() : undefined;
    const streamingTools = new Map<
      number,
      {
        id: string;
        name: string;
        arguments: string;
        initialInput: Record<string, unknown>;
        sawJsonDelta: boolean;
      }
    >();
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let stopReason: string | null = null;
    let streamComplete = false;
    let emittedToolCalls = 0;
    let emittedContent = false;
    const settledTools: Array<{ id: string; name: string; arguments: string }> = [];
    let totalStreamChars = 0;

    let streamTimeoutId: NodeJS.Timeout | undefined;
    const streamTimeoutMs = this.options.streamTimeoutMs ?? 60000;

    const resetStreamTimeout = () => {
      if (streamTimeoutId) clearTimeout(streamTimeoutId);
      streamTimeoutId = setTimeout(() => {
        chatController.abort(
          new DOMException(
            `Stream reading timed out after ${
              Math.round(streamTimeoutMs / 1000)
            } seconds of inactivity.`,
            "TimeoutError",
          ),
        );
      }, streamTimeoutMs);
    };

    try {
      resetStreamTimeout();
      readLoop: while (true) {
        const { done, value } = await reader.read();
        resetStreamTimeout();
        let accumulatedText = "";
        let accumulatedThinking = "";

        const decoded = done
          ? `${decoder.decode()}${!sseParser && buffer.trim() ? "\n" : ""}`
          : decoder.decode(value, { stream: true });
        if (done && !decoded) break;
        totalStreamChars += decoded.length;
        if (totalStreamChars > MAX_STREAM_TOTAL_CHARS) {
          throw new Error(
            "Anthropic-compatible stream exceeded the safe total response limit.",
          );
        }
        let frames: Array<{ data: string; event?: string }>;
        if (sseParser) frames = sseParser.feed(decoded);
        else {
          buffer += decoded;
          if (buffer.length > MAX_STREAM_FRAME_CHARS)
            throw new Error(
              "Provider SSE frame exceeded the safe streaming limit.",
            );
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          frames = lines.flatMap((line) => {
            const trimmed = line.trim();
            return trimmed.startsWith("data:")
              ? [{ data: trimmed.slice(5).trimStart() }]
              : [];
          });
        }
        for (const frame of frames) {
          const rawData = frame.data;
          if (!rawData) continue;
          if (rawData === "[DONE]") {
            if (deepSeekSemantics)
              throw new Error(
                "DeepSeek Messages stream emitted a Chat Completions sentinel.",
              );
            continue;
          }
          try {
            const parsed = AnthropicStreamEventSchema.parse(
              JSON.parse(rawData),
            );
            if (sseParser && frame.event && frame.event !== parsed.type)
              throw new Error("DeepSeek Messages SSE event type mismatch.");
            if (parsed.type === "error" || parsed.error) {
              throw new Error(
                `Anthropic API error: ${
                  sanitizeProviderErrorText(parsed.error?.message || "unknown streaming error", [
                    key,
                  ])
                }`,
              );
            }

            if (parsed.type === "message_start") {
              if (deepSeekProfile) {
                yield {
                  type: "response_metadata",
                  requestedModel: input.model,
                  resolvedModel: parsed.message?.model,
                  providerRequestId: parsed.message?.id
                    || response.headers.get("x-request-id")
                    || response.headers.get("x-deepseek-request-id")
                    || undefined,
                  apiFormat: "anthropic",
                  modelVersion: deepSeekProfile.modelVersion,
                  reasoningEffort: input.thinking?.enabled === false
                    ? "none"
                    : getDeepSeekReasoningEffort(
                      input.thinking?.budgetTokens,
                      input.thinking?.effort,
                    ),
                  endpointKind: this.isOfficialDeepSeekEndpoint()
                    ? "official"
                    : "gateway",
                };
              }
              if (parsed.message?.usage) {
                inputTokens = parsed.message.usage.input_tokens || 0;
                outputTokens = parsed.message.usage.output_tokens || 0;
                cacheReadTokens = parsed.message.usage.cache_read_input_tokens || 0;
                cacheWriteTokens = parsed.message.usage.cache_creation_input_tokens || 0;
              }
            } else if (parsed.type === "content_block_start") {
              const idx = parsed.index;
              const block = parsed.content_block;
              if (
                idx !== undefined
                && block?.type === "tool_use"
                && block.id
                && block.name
              ) {
                if (
                  !streamingTools.has(idx)
                  && streamingTools.size >= MAX_STREAM_TOOL_CALLS
                ) {
                  throw new Error(
                    "Anthropic-compatible stream returned too many tool calls.",
                  );
                }
                streamingTools.set(idx, {
                  id: block.id,
                  name: block.name,
                  arguments: "",
                  initialInput: block.input,
                  sawJsonDelta: false,
                });
              }
            } else if (parsed.type === "content_block_delta") {
              const idx = parsed.index;
              const delta = parsed.delta;
              if (delta?.type === "text_delta" && delta.text) {
                accumulatedText += delta.text;
              } else if (delta?.type === "thinking_delta" && delta.thinking) {
                accumulatedThinking += delta.thinking;
              } else if (delta?.type === "signature_delta" && delta.signature) {
                if (accumulatedThinking) {
                  emittedContent = true;
                  yield { type: "thinking_delta", text: accumulatedThinking };
                  accumulatedThinking = "";
                }
                yield {
                  type: "thinking_delta",
                  text: "",
                  signature: delta.signature,
                };
              } else if (
                delta?.type === "input_json_delta"
                && typeof delta.partial_json === "string"
                && idx !== undefined
              ) {
                const tool = streamingTools.get(idx);
                if (tool && delta.partial_json.length > 0) {
                  tool.sawJsonDelta = true;
                  tool.arguments += delta.partial_json;
                  if (tool.arguments.length > MAX_TOOL_ARGUMENT_CHARS) {
                    throw new Error(
                      "Anthropic-compatible stream returned oversized JSON tool arguments.",
                    );
                  }
                }
              }
            } else if (parsed.type === "content_block_stop") {
              const idx = parsed.index;
              const tool = idx === undefined ? undefined : streamingTools.get(idx);
              if (tool && idx !== undefined) {
                if (!tool.sawJsonDelta && tool.arguments === "") {
                  tool.arguments = JSON.stringify(tool.initialInput ?? {});
                }
                if (!deepSeekSemantics)
                  parseJsonObjectToolArguments(tool.arguments, {
                    oversized: "Anthropic-compatible tool arguments exceed the safe size limit.",
                    malformed: "Anthropic-compatible tool arguments contain malformed JSON.",
                    invalid: "Anthropic-compatible tool arguments must be a JSON object.",
                  });
                if (accumulatedText) {
                  emittedContent = true;
                  yield { type: "text_delta", text: accumulatedText };
                  accumulatedText = "";
                }
                if (accumulatedThinking) {
                  emittedContent = true;
                  yield { type: "thinking_delta", text: accumulatedThinking };
                  accumulatedThinking = "";
                }
                const toolCall = {
                  id: tool.id,
                  name: tool.name,
                  arguments: tool.arguments,
                };
                if (deepSeekSemantics) settledTools.push(toolCall);
                else yield { type: "tool_call", toolCall };
                emittedToolCalls += 1;
                streamingTools.delete(idx);
              }
            } else if (parsed.type === "message_delta") {
              if (parsed.delta?.stop_reason) {
                stopReason = parsed.delta.stop_reason;
              }
              if (parsed.usage) {
                if (typeof parsed.usage.input_tokens === "number") {
                  inputTokens = parsed.usage.input_tokens;
                }
                if (typeof parsed.usage.cache_read_input_tokens === "number") {
                  cacheReadTokens = parsed.usage.cache_read_input_tokens;
                }
                if (typeof parsed.usage.cache_creation_input_tokens === "number") {
                  cacheWriteTokens = parsed.usage.cache_creation_input_tokens;
                }
                outputTokens = parsed.usage.output_tokens || outputTokens;
              }
            } else if (parsed.type === "message_stop") {
              streamComplete = true;
            }
          } catch (error) {
            if (
              error instanceof Error
              && error.message.startsWith("Anthropic API error:")
            ) {
              throw error;
            }
            throw new Error(
              `Invalid Anthropic-compatible SSE frame: ${
                sanitizeProviderErrorText(toError(error).message, [key])
              }`,
            );
          }
          if (accumulatedText) {
            emittedContent = true;
            yield { type: "text_delta", text: accumulatedText };
            accumulatedText = "";
          }
          if (accumulatedThinking) {
            emittedContent = true;
            yield { type: "thinking_delta", text: accumulatedThinking };
            accumulatedThinking = "";
          }
        }

        if (streamComplete) {
          await reader.cancel().catch(() => {});
          break readLoop;
        }

        if (accumulatedText) {
          emittedContent = true;
          yield { type: "text_delta", text: accumulatedText };
        }
        if (accumulatedThinking) {
          emittedContent = true;
          yield { type: "thinking_delta", text: accumulatedThinking };
        }
        if (done) break;
      }

      if (stopReason === null) {
        throw new Error(
          "Anthropic-compatible stream ended before a stop reason was received.",
        );
      }
      if (streamingTools.size > 0) {
        throw new Error(
          "Anthropic-compatible stream ended with an incomplete tool call.",
        );
      }
      const finishError = modelFinishReasonError(stopReason);
      if (!finishError) validateToolStopReason(stopReason, emittedToolCalls);
      if (deepSeekSemantics && !finishError) {
        if (!streamComplete)
          throw new Error(
            "DeepSeek Messages stream ended before message_stop.",
          );
        validateCompleteToolCallBatch(settledTools);
        for (const toolCall of settledTools)
          yield { type: "tool_call", toolCall };
      }

      const totalInputTokens = deepSeekSemantics
        ? inputTokens
        : inputTokens + cacheReadTokens + cacheWriteTokens;
      yield {
        type: "usage",
        usage: {
          inputTokens: totalInputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          cacheMissTokens: deepSeekSemantics
            ? Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens)
            : inputTokens,
          totalTokens: totalInputTokens + outputTokens,
        },
      };
      if (finishError) {
        yield {
          type: "error",
          error: normalizeProviderStreamError(
            finishError,
            [key],
            emittedContent || emittedToolCalls > 0,
          ),
        };
      } else {
        yield { type: "done" };
      }
    } catch (error: unknown) {
      const abortReason = chatController.signal.aborted
        ? chatController.signal.reason
        : input.abortSignal?.aborted
        ? input.abortSignal.reason
        : undefined;
      yield {
        type: "error",
        error: normalizeProviderStreamError(
          abortReason ?? error,
          [key],
          emittedContent || emittedToolCalls > 0,
        ),
      };
    } finally {
      if (streamTimeoutId) clearTimeout(streamTimeoutId);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
