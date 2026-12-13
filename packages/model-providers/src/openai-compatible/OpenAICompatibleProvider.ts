import { resolveModelAdaptation } from "../ModelAdaptation.js";
import {
  validateDeepSeekV4RequestInput,
  serializeDeepSeekRequest,
  applyDeepSeekSamplingPolicy,
  validateDeepSeekToolHistory,
} from "../deepseek/DeepSeekRequestPolicy.js";
import {
  chatWithDeepSeekResponses,
  DeepSeekResponsesUnavailableError,
} from "../deepseek/DeepSeekResponsesApi.js";
import {
  DEEPSEEK_V4_CONTEXT_TOKENS,
  DEEPSEEK_V4_EFFECTIVE_CONTEXT_PERCENT,
  DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
  isOfficialDeepSeekApi,
} from "../deepseek/DeepSeekV4.js";
import { canonicalizeModelChatInput, validateDeepSeekUserId } from "../request/CanonicalRequest.js";
import { modelOverride } from "../request/ModelCapabilities.js";
import { ProviderConnectionPreheater } from "../transport/ProviderConnectionPreheater.js";
import {
  credentialEnvironment,
  providerHeaders,
  resolveCredential,
} from "../transport/ProviderCredentials.js";
import { providerEndpoint, postProviderJson } from "../transport/ProviderHttp.js";
import { ProviderError } from "../transport/ProviderErrors.js";
import { invokeProvider } from "../transport/ProviderInvocation.js";
import {
  type ModelProvider,
  type ModelEmbeddingOptions,
  type ModelChatInput,
  type ModelEvent,
  type ModelCapabilities,
  type ProviderRuntimeOptions,
} from "../types.js";
import { embedBatch, completeText, type CompletionOptions } from "./OpenAIAuxiliary.js";
import { buildChatRequest } from "./OpenAIChatRequest.js";
import { readChatResponse } from "./OpenAIChatResponse.js";
import { readChatStream } from "./OpenAIChatStream.js";
import { vertexAuth, vertexOpenAIBase } from "./VertexAI.js";

export class OpenAICompatibleProvider implements ModelProvider {
  private readonly vertexBase?: string;
  private static readonly RESPONSES_CIRCUIT_TTL_MS = 5 * 60 * 1000;
  private readonly connectionPreheater: ProviderConnectionPreheater;
  private responsesEndpointCircuit: { unavailableUntil: number; status: number } | undefined;
  id = "openai-compatible";
  type: ModelProvider["type"] = "openai-compatible";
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
    private baseUrl = "https://api.deepseek.com",
    private options: ProviderRuntimeOptions = {},
  ) {
    this.vertexBase = vertexOpenAIBase(baseUrl);
    this.connectionPreheater = new ProviderConnectionPreheater(
      baseUrl,
      options.disablePreheat,
    );
    if (options.id) {
      this.id = options.id;
    }
  }

  public initialize(): Promise<void> {
    return this.connectionPreheater.initialize();
  }

  private getDefaultApiKeyEnv() {
    return credentialEnvironment(this.baseUrl, this.options) ?? "apiKeyEnv for this gateway";
  }
  private resolveApiKey() {
    if (this.apiKey === "ollama-no-key") return undefined;
    return resolveCredential(this.baseUrl, this.options, this.apiKey);
  }
  private buildJsonHeaders(key?: string) {
    return providerHeaders(
      this.vertexBase ? vertexAuth(this.options, key) : this.options,
      key,
      "chat",
    );
  }

  public getModelCapabilities(model: string): ModelCapabilities {
    const lowercase = model.toLowerCase();
    const isReasoner = lowercase.includes("reasoner")
      || lowercase.includes("r1")
      || lowercase.includes("v4-pro");

    const isOpenAIReasoner = this.id === "openai"
      && (/^o\d/.test(lowercase)
        || lowercase.includes("reasoning")
        || lowercase.includes("gpt-5"));
    const isLegacyNonStreamingOpenAIReasoner = this.id === "openai"
      && (lowercase.startsWith("o1") || lowercase.includes("o1-"));

    const modelAdaptation = resolveModelAdaptation(model);
    const deepSeekV4Profile = modelAdaptation.family === "deepseek-v4"
      ? modelAdaptation.deepSeekV4
      : undefined;
    const supportsNativeTools = !(
      lowercase.includes("o1-preview") || lowercase.includes("o1-mini")
    );

    const inferred: ModelCapabilities = {
      streaming: !isLegacyNonStreamingOpenAIReasoner,
      toolCalls: supportsNativeTools,
      jsonMode: deepSeekV4Profile ? true : !isReasoner,
      thinking: Boolean(deepSeekV4Profile) || isReasoner || isOpenAIReasoner,
      ...(isOpenAIReasoner && !isLegacyNonStreamingOpenAIReasoner
        ? { reasoningEfforts: ["low", "medium", "high"] as ModelCapabilities["reasoningEfforts"] }
        : {}),
      vision: deepSeekV4Profile
        ? deepSeekV4Profile.vision
        : (Boolean(this.vertexBase) && /^(?:google\/)?gemini-/.test(lowercase))
          || lowercase.includes("vision")
          || lowercase.includes("gpt-4o")
          || lowercase.includes("claude-3"),
      promptCaching: true,
      ...(deepSeekV4Profile
        ? {
          maxContextTokens: DEEPSEEK_V4_CONTEXT_TOKENS,
          maxOutputTokens: DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
          apiFormats: deepSeekV4Profile.supportsResponses
            ? (["chat-completions", "responses"] as const)
            : (["chat-completions"] as const),
          reasoningEfforts: [...deepSeekV4Profile.reasoningEfforts],
          parallelToolCalls: deepSeekV4Profile.parallelToolCalls,
          modelVersion: deepSeekV4Profile.modelVersion,
          ...(deepSeekV4Profile.vision
            ? { maxImages: 16, maxImageBytes: 10 * 1024 * 1024 }
            : {}),
          effectiveContextWindowPercent: DEEPSEEK_V4_EFFECTIVE_CONTEXT_PERCENT,
        }
        : {}),
    };
    return {
      ...inferred,
      ...(this.options.capabilities || {}),
      ...(modelOverride(model, this.options.modelCapabilities) || {}),
    };
  }

  public chat(input: ModelChatInput): AsyncIterable<ModelEvent> {
    return invokeProvider(
      input,
      this.options,
      () => this.resolveApiKey(),
      (request, key) => this.dispatch(request, key),
    );
  }
  private async *dispatch(input: ModelChatInput, key?: string): AsyncGenerator<ModelEvent> {
    input = canonicalizeModelChatInput(input);
    validateDeepSeekUserId(input.userId);
    if (!key && this.apiKey !== "ollama-no-key") {
      const keyEnv = this.getDefaultApiKeyEnv();
      yield {
        type: "error",
        error: new ProviderError(
          "MISSING_API_KEY",
          `API key missing for ${this.id} provider. Please set ${keyEnv}.`,
          { delivery: "not_sent" },
        ),
      };
      return;
    }

    const isOfficialDeepSeek = isOfficialDeepSeekApi(this.baseUrl);
    const modelAdaptation = resolveModelAdaptation(input.model);
    const deepSeekV4Profile = modelAdaptation.family === "deepseek-v4"
      ? modelAdaptation.deepSeekV4
      : undefined;
    const isDeepSeekV4 = Boolean(deepSeekV4Profile);
    const capabilities = this.getModelCapabilities(input.model);
    if (
      isOfficialDeepSeek
      && (!deepSeekV4Profile || !deepSeekV4Profile.officialRequestModel)
    ) {
      yield {
        type: "error",
        error: new ProviderError(
          "INVALID_REQUEST",
          "Unsupported or retired model for the official DeepSeek API. Set your model to deepseek-flash or deepseek-v4-pro.",
          { delivery: "not_sent" },
        ),
      };
      return;
    }

    const requestExtraBody = { ...(this.options.extraBody ?? {}) };
    if (isDeepSeekV4 && deepSeekV4Profile) {
      validateDeepSeekV4RequestInput(input);
      validateDeepSeekToolHistory(input.messages);
      const enabled = capabilities.thinking
        && (input.thinking?.enabled
          ?? deepSeekV4Profile.optimizedThinkingDefault);
      applyDeepSeekSamplingPolicy(
        requestExtraBody,
        enabled,
        deepSeekV4Profile.lane,
      );
    }

    const requestedApiFormat = this.options.deepSeekApiFormat ?? "chat-completions";
    const circuitOpen = requestedApiFormat === "auto"
      && this.responsesEndpointCircuit !== undefined
      && this.responsesEndpointCircuit.unavailableUntil > Date.now();
    const useResponses = deepSeekV4Profile?.supportsResponses === true
      && (requestedApiFormat === "responses"
        || (requestedApiFormat === "auto" && !isOfficialDeepSeek))
      && !circuitOpen;
    let responsesFallbackStatus: number | undefined = circuitOpen
      ? this.responsesEndpointCircuit?.status
      : undefined;
    if (useResponses && deepSeekV4Profile) {
      try {
        const responsesInput: ModelChatInput = {
          ...input,
          stream: input.stream !== false && capabilities.streaming,
          tools: capabilities.toolCalls ? input.tools : undefined,
          responseFormat: capabilities.jsonMode ? input.responseFormat : "text",
          thinking: capabilities.thinking ? input.thinking : { enabled: false },
        };
        yield* chatWithDeepSeekResponses(responsesInput, {
          endpoint: providerEndpoint(this.baseUrl, "/v1/responses"),
          headers: {
            ...this.buildJsonHeaders(key),
            Accept: responsesInput.stream ? "text/event-stream" : "application/json",
          },
          apiKey: key,
          runtime: this.options,
          profile: deepSeekV4Profile,
          requestModel: isOfficialDeepSeek
            ? deepSeekV4Profile.canonicalModel
            : input.model,
          official: isOfficialDeepSeek,
        });
        this.responsesEndpointCircuit = undefined;
        return;
      } catch (error: unknown) {
        if (
          requestedApiFormat !== "auto"
          || !(error instanceof DeepSeekResponsesUnavailableError)
        ) {
          throw error;
        }
        responsesFallbackStatus = error.status;
        this.responsesEndpointCircuit = {
          status: error.status,
          unavailableUntil: Date.now() + OpenAICompatibleProvider.RESPONSES_CIRCUIT_TTL_MS,
        };
      }
    }

    const { body, deepSeekThinkingEnabled } = buildChatRequest(
      input,
      capabilities,
      this.id,
      isOfficialDeepSeek,
      deepSeekV4Profile,
      requestExtraBody,
      this.id === "oauth-openrouter" || /^https:\/\/openrouter\.ai\//i.test(this.baseUrl),
    );
    if (this.vertexBase) {
      if (body.model.startsWith("gemini-")) body.model = "google/" + body.model;
      delete body.user_id;
      delete body.thinking;
    }
    const response = await postProviderJson({
      url: this.vertexBase
        ? this.vertexBase + "/chat/completions"
        : providerEndpoint(this.baseUrl, "/v1/chat/completions"),
      label: isDeepSeekV4 ? "DeepSeek" : "OpenAI-compatible",
      headers: {
        ...this.buildJsonHeaders(key),
        Accept: body.stream ? "text/event-stream" : "application/json",
      },
      body: isDeepSeekV4 ? serializeDeepSeekRequest(body) : JSON.stringify(body),
      signal: input.abortSignal,
      runtime: this.options,
      key,
      retries: useResponses
        ? 0
        : input.retryBudget ?? this.options.maxRetries ?? (isOfficialDeepSeek ? 0 : 2),
    });
    const ctx = {
      input,
      key,
      isOfficialDeepSeek,
      deepSeekV4Profile,
      deepSeekThinkingEnabled,
      responsesFallbackStatus,
      timeoutMs: this.options.streamTimeoutMs,
    };
    yield* body.stream ? readChatStream(ctx, response) : readChatResponse(ctx, response);
  }
  private async auxiliaryEndpoint(operation: string, signal?: AbortSignal) {
    const key = this.options.accessToken
      ? await this.options.accessToken(signal)
      : this.resolveApiKey();
    if (!key && this.apiKey !== "ollama-no-key")
      throw new Error(
        "API key missing for " + operation + " provider. Please set " + this.getDefaultApiKeyEnv()
          + ".",
      );
    return {
      key,
      baseUrl: this.baseUrl,
      runtime: this.options,
      headers: this.buildJsonHeaders(key),
    };
  }
  async embed(texts: string[], options?: ModelEmbeddingOptions) {
    options?.abortSignal?.throwIfAborted();
    if (!texts.length) return [];
    return embedBatch(
      await this.auxiliaryEndpoint("embedding", options?.abortSignal),
      texts,
      options,
    );
  }
  async complete(prompt: string, options?: CompletionOptions) {
    options?.abortSignal?.throwIfAborted();
    return completeText(
      await this.auxiliaryEndpoint("completion", options?.abortSignal),
      prompt,
      options,
    );
  }
}
