import { z } from "zod";
import { validateJsonObjectToolArguments } from "../ToolArguments.js";
import { ProviderError, sanitizeProviderErrorText } from "../transport/ProviderErrors.js";
import {
  type ModelChatInput,
  type ModelEvent,
  type CoBunToolCall,
  type ProviderRuntimeOptions,
} from "../types.js";
import { getDeepSeekReasoningEffort, type DeepSeekV4ModelProfile } from "./DeepSeekV4.js";

const TokenCountSchema = z.number().int().nonnegative().max(1_000_000_000);
const CollectionIndexSchema = z.number().int().nonnegative().max(1_000_000);

const ResponsesUsageSchema = z
  .object({
    input_tokens: TokenCountSchema.optional(),
    output_tokens: TokenCountSchema.optional(),
    total_tokens: TokenCountSchema.optional(),
    input_tokens_details: z
      .object({
        cached_tokens: TokenCountSchema.optional(),
        cache_write_tokens: TokenCountSchema.optional(),
      })
      .passthrough()
      .optional(),
    output_tokens_details: z
      .object({ reasoning_tokens: TokenCountSchema.optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

const ResponsesErrorSchema = z
  .object({
    message: z.string().optional(),
    code: z.union([z.string(), z.number()]).nullable().optional(),
  })
  .passthrough();

export const ResponsesContentPartSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  refusal: z.string().optional(),
}).passthrough();

export const ResponsesOutputItemSchema = z
  .object({
    id: z.string().optional(),
    type: z.string(),
    role: z.string().optional(),
    call_id: z.string().optional(),
    name: z.string().optional(),
    arguments: z.string().optional(),
    summary: z
      .array(
        z
          .object({
            type: z.string().optional(),
            text: z.string().optional(),
          })
          .passthrough(),
      )
      .max(10_000)
      .optional(),
    content: z
      .union([
        z.string(),
        z.array(ResponsesContentPartSchema).max(10_000),
      ])
      .optional(),
  })
  .passthrough();

export const ResponsesEnvelopeSchema = z
  .object({
    id: z.string().optional(),
    model: z.string().optional(),
    status: z.string().optional(),
    // Official streaming lifecycle events report `usage: null` until the
    // terminal response carries token accounting.
    usage: ResponsesUsageSchema.nullish(),
    error: ResponsesErrorSchema.nullish(),
    incomplete_details: z
      .object({ reason: z.string().optional() })
      .passthrough()
      .nullish(),
  })
  .passthrough();

export const DeepSeekResponseSchema = ResponsesEnvelopeSchema.extend({
  output: z.array(ResponsesOutputItemSchema).max(10_000).prefault([]),
});

export const ResponsesStreamEventSchema = z
  .object({
    type: z.string().optional(),
    event: z.string().optional(),
    sequence_number: CollectionIndexSchema.optional(),
    output_index: CollectionIndexSchema.optional(),
    content_index: CollectionIndexSchema.optional(),
    summary_index: CollectionIndexSchema.optional(),
    item_id: z.string().optional(),
    name: z.string().optional(),
    call_id: z.string().optional(),
    delta: z.string().optional(),
    text: z.string().optional(),
    refusal: z.string().optional(),
    arguments: z.string().optional(),
    code: z.union([z.string(), z.number()]).optional(),
    message: z.string().optional(),
    item: z.unknown().optional(),
    part: z.unknown().optional(),
    response: ResponsesEnvelopeSchema.optional(),
  })
  .passthrough();

export type ResponsesEnvelope = z.infer<typeof ResponsesEnvelopeSchema>;
export type ResponsesOutputItem = z.infer<typeof ResponsesOutputItemSchema>;

export interface DeepSeekResponsesTransportOptions {
  endpoint: string;
  headers: Record<string, string>;
  apiKey?: string;
  runtime: ProviderRuntimeOptions;
  profile?: DeepSeekV4ModelProfile;
  requestModel?: string;
  official?: boolean;
}

export function toolCallFromItem(
  item: ResponsesOutputItem,
): CoBunToolCall | undefined {
  if (item.type !== "function_call") return undefined;
  if (!item.call_id || !item.name || item.arguments === undefined) {
    throw new Error("DeepSeek returned an incomplete function call.");
  }
  validateJsonObjectToolArguments(item.arguments);
  return { id: item.call_id, name: item.name, arguments: item.arguments };
}

export function terminalResponseError(
  response: ResponsesEnvelope,
  apiKey?: string,
): Error | undefined {
  if (response.error?.message) {
    return new ProviderError(
      "SERVER",
      `DeepSeek Responses API error: ${
        sanitizeProviderErrorText(response.error.message, [apiKey])
      }`,
      { retryable: true },
    );
  }
  if (response.status === "completed" || response.status === undefined) {
    return undefined;
  }
  if (response.status === "incomplete") {
    const reason = response.incomplete_details?.reason;
    return new ProviderError(
      reason === "max_output_tokens" ? "OUTPUT_LIMIT" : "STREAM_CLOSED",
      reason === "max_output_tokens"
        ? "Model output was truncated at the configured token limit. Increase the output limit or reduce the requested scope."
        : `DeepSeek response was incomplete${reason ? ` (${reason})` : ""}.`,
    );
  }
  return new ProviderError("SERVER", "DeepSeek Responses API failed.", {
    retryable: true,
  });
}

export function responseMetadata(
  input: ModelChatInput,
  profile: DeepSeekV4ModelProfile | undefined,
  response: ResponsesEnvelope,
  requestId?: string,
  official = true,
): ModelEvent {
  return {
    type: "response_metadata",
    requestedModel: input.model,
    resolvedModel: response.model,
    providerRequestId: response.id || requestId,
    apiFormat: "responses",
    modelVersion: profile?.modelVersion,
    reasoningEffort: input.thinking?.enabled === false
      ? "none"
      : !profile
      ? input.thinking?.effort
      : getDeepSeekReasoningEffort(
        input.thinking?.budgetTokens,
        input.thinking?.effort,
      ),
    endpointKind: official ? "official" : "gateway",
  };
}
