import { buildResponsesRequest } from "../openai/ResponsesRequest.js";
import type { ModelChatInput, ModelEvent } from "../types.js";
import {
  providerJsonResponseError,
  sanitizeProviderErrorText,
} from "../transport/ProviderErrors.js";
import { serializeDeepSeekRequest } from "./DeepSeekRequestPolicy.js";
import { type DeepSeekResponsesTransportOptions } from "./DeepSeekResponsesProtocol.js";
import { buildDeepSeekResponsesRequest } from "./DeepSeekResponsesRequest.js";
import { parseStreamingResponse } from "./DeepSeekResponsesStream.js";
import { parseNonStreamingResponse } from "./DeepSeekResponsesJson.js";
import { postProviderJson } from "../transport/ProviderHttp.js";

export {
  buildDeepSeekResponsesRequest,
  type DeepSeekResponsesRequestBody,
} from "./DeepSeekResponsesRequest.js";
export type { DeepSeekResponsesTransportOptions } from "./DeepSeekResponsesProtocol.js";
/** Signals that automatic routing may safely retry via Chat Completions. */
export class DeepSeekResponsesUnavailableError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DeepSeekResponsesUnavailableError";
  }
}

function isResponsesEndpointUnavailable(
  status: number,
  detail: string,
): boolean {
  // A model lookup failure does not mean the gateway lacks Responses support.
  if (
    status === 404
    && /model[_ -]not[_ -]found|model has no published rate|unknown model/i.test(detail)
  ) {
    return false;
  }
  if ([404, 405, 501].includes(status)) return true;
  if (status !== 400) return false;
  const normalized = detail.toLowerCase();
  return (
    /(?:responses? api|responses? endpoint|route|path)/.test(normalized)
    && /(?:not supported|unsupported|not found|unknown|unavailable)/.test(
      normalized,
    )
  );
}

/** Executes a configured Responses-compatible transport and normalizes events. */
export async function* chatWithDeepSeekResponses(
  input: ModelChatInput,
  options: DeepSeekResponsesTransportOptions,
): AsyncIterable<ModelEvent> {
  const label = options.profile ? "DeepSeek Responses" : "OpenAI Responses";
  const body = !options.profile
    ? { ...options.runtime.extraBody, ...buildResponsesRequest(input, false) }
    : buildDeepSeekResponsesRequest(
      input,
      options.profile,
      options.runtime.extraBody,
      options.requestModel,
    );

  const response = await postProviderJson({
    url: options.endpoint,
    label,
    headers: options.headers,
    body: options.profile ? serializeDeepSeekRequest(body) : JSON.stringify(body),
    signal: input.abortSignal,
    key: options.apiKey,
    runtime: options.runtime,
    retries: input.retryBudget ?? options.runtime.maxRetries ?? 0,
    onRejection(status, detail) {
      if (isResponsesEndpointUnavailable(status, detail)) {
        throw new DeepSeekResponsesUnavailableError(
          status,
          label + " API is unavailable (HTTP " + status + ")"
            + (detail
              ? ": "
                + sanitizeProviderErrorText(detail, [
                  options.apiKey,
                  ...Object.values(options.runtime.headers ?? {}),
                ])
              : "."),
        );
      }
    },
  });
  if (body.stream) yield* parseStreamingResponse(input, options, response);
  else {
    try {
      yield* parseNonStreamingResponse(input, options, response);
    } catch (error) {
      throw providerJsonResponseError(
        label,
        error,
        [options.apiKey],
        input.abortSignal,
      );
    }
  }
}
