import { AnthropicCompatibleProvider } from "../anthropic-compatible/AnthropicCompatibleProvider.js";

import { ModelProvider, ProviderRuntimeOptions } from "../types.js";

export class AnthropicProvider extends AnthropicCompatibleProvider {
  override id = "anthropic";
  override type: ModelProvider["type"] = "anthropic";

  constructor(
    apiKey?: string,
    baseUrl = "https://api.anthropic.com",
    options: ProviderRuntimeOptions = {},
  ) {
    super(apiKey, baseUrl, options);
  }
}
