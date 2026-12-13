import { resolveDeepSeekModelProfile } from "../ModelAdaptation.js";
import {
  DEEPSEEK_V4_CONTEXT_TOKENS,
  DEEPSEEK_V4_EFFECTIVE_CONTEXT_PERCENT,
  DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
  isOfficialDeepSeekApi,
} from "../deepseek/DeepSeekV4.js";
import { canonicalizeModelChatInput } from "../request/CanonicalRequest.js";
import { modelOverride } from "../request/ModelCapabilities.js";
import { ProviderConnectionPreheater } from "../transport/ProviderConnectionPreheater.js";
import {
  credentialEnvironment,
  providerHeaders,
  resolveCredential,
} from "../transport/ProviderCredentials.js";
import { providerEndpoint } from "../transport/ProviderHttp.js";
import { ProviderError } from "../transport/ProviderErrors.js";
import { invokeProvider } from "../transport/ProviderInvocation.js";
import {
  type ModelProvider,
  type ModelChatInput,
  type ModelEvent,
  type ModelCapabilities,
  type ProviderRuntimeOptions,
} from "../types.js";
import { sendMessagesRequest } from "./AnthropicMessagesExchange.js";
import { buildMessagesRequest } from "./AnthropicMessagesRequest.js";
import { readMessagesResponse } from "./AnthropicMessagesResponse.js";
import { readMessagesStream } from "./AnthropicMessagesStream.js";
import { claudeThinkingProfile, hasLegacyClaudeThinking } from "./ClaudeThinkingPolicy.js";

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

  private getDefaultApiKeyEnv() {
    return credentialEnvironment(this.baseUrl, this.options) ?? "apiKeyEnv for this gateway";
  }
  private resolveApiKey() {
    return resolveCredential(this.baseUrl, this.options, this.apiKey);
  }
  private buildJsonHeaders(key?: string) {
    return providerHeaders(this.options, key, "messages");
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
        ...(modelOverride(model, this.options.modelCapabilities) || {}),
      };
    }
    const lowercase = model.toLowerCase();
    const claudeProfile = claudeThinkingProfile(model);
    const isClaude = lowercase.includes("claude");
    const inferred: ModelCapabilities = {
      streaming: true,
      toolCalls: true,
      jsonMode: true,
      thinking: Boolean(claudeProfile)
        || hasLegacyClaudeThinking(model)
        || lowercase.includes("thinking")
        || lowercase.includes("sonnet-3-7")
        || lowercase.includes("sonnet-4")
        || lowercase.includes("opus-4"),
      vision: isClaude,
      promptCaching: true,
      ...(claudeProfile
        ? {
          reasoningEfforts: claudeProfile.xhigh
            ? ["low", "medium", "high", "xhigh", "max"]
            : ["low", "medium", "high", "max"],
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
    if (!key) {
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

    const official = this.isOfficialDeepSeekEndpoint();
    const request = buildMessagesRequest(
      input,
      this.getModelCapabilities(input.model),
      this.baseUrl,
      this.options,
      official,
    );
    const { response, prefixRecovery } = await sendMessagesRequest(
      request,
      input,
      this.options,
      providerEndpoint(this.baseUrl, "/v1/messages"),
      key,
      official,
      this.buildJsonHeaders(key),
    );
    const ctx = {
      request,
      input,
      key,
      official,
      prefixRecovery,
      timeoutMs: this.options.streamTimeoutMs,
    };
    yield* request.body.stream
      ? readMessagesStream(ctx, response)
      : readMessagesResponse(ctx, response);
  }
}
