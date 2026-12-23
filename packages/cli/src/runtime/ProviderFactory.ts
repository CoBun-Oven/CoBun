import { HEARTH_BASE_URL, HEARTH_CREDENTIAL_SLOT, type CoBunConfig } from "@cobun-oven/config";
import {
  ChatGPTProvider,
  AnthropicProvider,
  AnthropicCompatibleProvider,
  DeepSeekProvider,
  OpenAICompatibleProvider,
  ModelAwareProvider,
  isOfficialDeepSeekApi,
  OllamaProvider,
  OpenAIProvider,
  type ModelProvider,
  providerRuntimeOptions,
} from "@cobun-oven/model-providers";

import { profileSession } from "./oauth/ProfileSession.js";

export function createProviderFromConfig(config: CoBunConfig): ModelProvider {
  const providerName = config.provider.default;
  const pConfig = config.providers[providerName];
  if (!Object.hasOwn(config.providers, providerName) || !pConfig) {
    throw new Error(
      `Provider "${providerName}" is not defined in configuration.`,
    );
  }

  // Keep a stable reference so background discoveries also reach a running adapter.
  pConfig.modelCapabilities ??= {};
  if (pConfig.oauth) {
    const session = profileSession(providerName, pConfig);
    const accessToken = (signal?: AbortSignal) => session.accessToken(signal);
    if (pConfig.oauth === "chatgpt") {
      return new ChatGPTProvider(
        pConfig.models ??= [],
        accessToken,
        fetch,
        pConfig.modelCapabilities,
      );
    }
    return new OpenAICompatibleProvider(undefined, pConfig.baseUrl, {
      id: providerName,
      modelCapabilities: pConfig.modelCapabilities,
      accessToken,
      disablePreheat: true,
    });
  }

  const providerOptions = providerRuntimeOptions(providerName, pConfig);
  const baseUrl = pConfig.baseUrl;
  // Include existing account profiles without rewriting them or overriding a manual protocol.
  if (
    providerName === "hearth" && baseUrl === HEARTH_BASE_URL
    && pConfig.apiKeyEnv === HEARTH_CREDENTIAL_SLOT && pConfig.type === "openai-compatible"
  ) {
    providerOptions.apiFormat ??= "auto";
    providerOptions.capabilities = {
      apiFormats: ["responses", "chat-completions"],
      ...providerOptions.capabilities,
    };
  }

  if (
    pConfig.type === "deepseek"
    || (pConfig.type === "openai-compatible"
      && baseUrl !== undefined
      && isOfficialDeepSeekApi(baseUrl))
  ) {
    return new DeepSeekProvider(
      undefined,
      baseUrl ?? "https://api.deepseek.com",
      providerOptions,
    );
  }

  if (pConfig.type === "anthropic-compatible") {
    return new AnthropicCompatibleProvider(
      undefined,
      baseUrl ?? "https://api.anthropic.com",
      providerOptions,
    );
  }
  if (pConfig.type === "openai-compatible") {
    const generic = new OpenAICompatibleProvider(
      undefined,
      baseUrl ?? "https://api.openai.com/v1",
      providerOptions,
    );
    // A gateway may expose DeepSeek under an otherwise generic provider id.
    // Keep its ordinary models on the generic wire format, but select the
    // DeepSeek serializer automatically whenever the requested model is a
    // known DeepSeek family member.
    const deepSeek = new DeepSeekProvider(
      undefined,
      baseUrl ?? "https://api.openai.com/v1",
      providerOptions,
    );
    return new ModelAwareProvider(generic, deepSeek);
  }
  if (pConfig.type === "openai") {
    return new OpenAIProvider(
      undefined,
      baseUrl ?? "https://api.openai.com/v1",
      providerOptions,
    );
  }
  if (pConfig.type === "anthropic") {
    return new AnthropicProvider(
      undefined,
      baseUrl ?? "https://api.anthropic.com",
      providerOptions,
    );
  }
  if (pConfig.type === "ollama") {
    return new OllamaProvider(
      pConfig.baseUrl ?? "http://localhost:11434",
      providerOptions,
    );
  }

  throw new Error(`Unsupported provider type "${pConfig.type}".`);
}
