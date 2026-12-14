import { ProviderError } from "../transport/ProviderErrors.js";
import type { ModelCapabilities, ProviderRuntimeOptions } from "../types.js";

/** Keep legacy DeepSeek settings scoped to their model family. Unknown gateways default to Chat. */
export function selectProtocol(
  options: ProviderRuntimeOptions,
  baseUrl: string,
  capabilities: ModelCapabilities,
  deepSeek: boolean,
  officialDeepSeek: boolean,
  vertex: boolean,
  circuit?: { unavailableUntil: number; status: number },
) {
  const requestedApiFormat = options.apiFormat ?? (deepSeek ? options.deepSeekApiFormat : undefined)
    ?? "chat-completions";
  const circuitOpen = requestedApiFormat === "auto" && circuit
    && circuit.unavailableUntil > Date.now();
  const officialOpenAI = /^https:\/\/api\.openai\.com(?:\/v1)?\/?$/i.test(baseUrl);
  const preferResponses = capabilities.apiFormats?.includes("responses") ?? officialOpenAI;
  if (vertex && requestedApiFormat === "responses")
    throw new ProviderError(
      "INVALID_REQUEST",
      "Choose Chat Completions for this Vertex endpoint.",
      { delivery: "not_sent" },
    );
  const useResponses = !vertex && !circuitOpen
    && (requestedApiFormat === "responses"
      || (requestedApiFormat === "auto" && !officialDeepSeek && preferResponses));
  return {
    requestedApiFormat,
    fallback: circuitOpen ? circuit.status : undefined,
    officialOpenAI,
    useResponses,
  };
}
