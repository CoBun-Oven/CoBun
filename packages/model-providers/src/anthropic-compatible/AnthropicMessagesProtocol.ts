import { z } from "zod";
import { getDeepSeekReasoningEffort } from "../deepseek/DeepSeekV4.js";
import {
  type ModelChatInput,
  type ModelEvent,
  type ClaudeThinkingPrefixRecovery,
} from "../types.js";
import { type MessagesRequest } from "./AnthropicMessagesRequest.js";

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

export const AnthropicMessageResponseSchema = z
  .object({
    id: z.string().optional(),
    model: z.string().optional(),
    content: z.unknown(),
    usage: AnthropicUsageSchema.optional(),
    stop_reason: z.string().nullable().optional(),
  })
  .passthrough();

export const AnthropicStreamEventSchema = z.object({
  type: z.string().optional(),
  index: ProviderCollectionIndexSchema.optional(),
  message: z.object({
    id: z.string().optional(),
    model: z.string().optional(),
    usage: AnthropicUsageSchema.optional(),
  }).optional(),
  content_block: z.unknown().optional(),
  delta: z.unknown().optional(),
  usage: AnthropicUsageSchema.optional(),
  error: AnthropicErrorSchema.optional(),
});
export const AnthropicMessageDeltaSchema = z.object({
  stop_reason: z.string().nullable().optional(),
});
export const AnthropicResponseContentSchema = z.array(z.unknown()).max(10_000);
export function validateToolStopReason(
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

export interface MessagesContext {
  input: ModelChatInput;
  key: string;
  timeoutMs?: number;
  official: boolean;
  request: MessagesRequest;
  prefixRecovery?: ClaudeThinkingPrefixRecovery;
}

/** Publish the same reasoning and recovery provenance for either response format. */
export function* messagesMetadata(
  ctx: MessagesContext,
  response: Response,
  data: { model?: string; id?: string },
): Generator<ModelEvent> {
  const { input, prefixRecovery, official } = ctx;
  const { deepSeekProfile } = ctx.request;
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
      endpointKind: official
        ? "official"
        : "gateway",
    };
  }
  if (prefixRecovery) {
    yield {
      type: "response_metadata",
      requestedModel: input.model,
      resolvedModel: data.model,
      providerRequestId: data.id || response.headers.get("x-request-id") || undefined,
      apiFormat: "anthropic",
      endpointKind: "official",
      anthropicPrefixRecovery: prefixRecovery,
    };
  }
}
