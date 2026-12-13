import { z } from "zod";
import { validateCompleteToolCallBatch } from "../ToolArguments.js";
import { getDeepSeekReasoningEffort, type DeepSeekV4ModelProfile } from "../deepseek/DeepSeekV4.js";
import {
  modelFinishReasonError,
  normalizeProviderStreamError,
  providerJsonResponseError,
  sanitizeProviderError,
  sanitizeProviderErrorText,
  toError,
} from "../transport/ProviderErrors.js";
import { readProviderJsonResponse } from "../transport/ProviderHttp.js";
import { chatUsageReceipt } from "../transport/ProviderUsageReceipt.js";
import { type ModelChatInput, type ModelEvent } from "../types.js";
import {
  OpenAIChatChoices,
  OpenAIChatEnvelopeSchema,
  OpenAIChatMessageChoiceSchema,
} from "./OpenAIChatProtocol.js";

export interface ChatResponseContext {
  input: ModelChatInput;
  key?: string;
  timeoutMs?: number;
  isOfficialDeepSeek: boolean;
  deepSeekV4Profile?: DeepSeekV4ModelProfile;
  deepSeekThinkingEnabled: boolean;
  responsesFallbackStatus?: number;
}

/** Keep metadata identical across streaming and JSON responses. */
export function chatMetadata(
  ctx: ChatResponseContext,
  response: Response,
  data: { id?: string | null; model?: string | null },
): ModelEvent {
  const {
    input,
    deepSeekV4Profile,
    deepSeekThinkingEnabled,
    isOfficialDeepSeek,
    responsesFallbackStatus,
  } = ctx;
  return {
    type: "response_metadata",
    requestedModel: input.model,
    resolvedModel: data.model ?? undefined,
    providerRequestId: data.id
      || response.headers?.get?.("x-request-id")
      || response.headers?.get?.("x-deepseek-request-id")
      || undefined,
    ...(deepSeekV4Profile
      ? {
        apiFormat: "chat-completions" as const,
        modelVersion: deepSeekV4Profile?.modelVersion,
        reasoningEffort: deepSeekThinkingEnabled
          ? getDeepSeekReasoningEffort(
            input.thinking?.budgetTokens,
            input.thinking?.effort,
          )
          : ("none" as const),
        endpointKind: isOfficialDeepSeek
          ? ("official" as const)
          : ("gateway" as const),
        ...(responsesFallbackStatus !== undefined
          ? {
            apiFormatFallback: {
              from: "responses" as const,
              status: responsesFallbackStatus,
            },
          }
          : {}),
      }
      : {}),
  };
}
export function validateToolFinishReason(
  finishReason: string | null | undefined,
  toolCallCount: number,
): void {
  if (finishReason === "tool_calls" && toolCallCount === 0) {
    throw new Error(
      "DeepSeek reported a tool-call finish without returning a tool call.",
    );
  }
}

/** Validate the complete tool batch before releasing any call. */
export async function* readChatResponse(
  ctx: ChatResponseContext,
  response: Response,
): AsyncGenerator<ModelEvent> {
  const { input, key, isOfficialDeepSeek, deepSeekV4Profile } = ctx;
  const isDeepSeekV4 = !!deepSeekV4Profile;
  let data: z.infer<typeof OpenAIChatEnvelopeSchema>;
  try {
    data = OpenAIChatEnvelopeSchema.parse(
      await readProviderJsonResponse(response, ctx.timeoutMs, input.abortSignal),
    );
  } catch (error: unknown) {
    yield {
      type: "error",
      error: providerJsonResponseError("OpenAI-compatible", error, [key], input.abortSignal),
    };
    return;
  }
  const receipt = chatUsageReceipt(data.usage);
  if (receipt) yield { type: "usage", usage: receipt, final: true };
  if (data.error) {
    yield {
      type: "error",
      error: new Error(
        `DeepSeek API error: ${sanitizeProviderErrorText(data.error.message, [key])}`,
      ),
    };
    return;
  }
  let choice: z.infer<typeof OpenAIChatMessageChoiceSchema>;
  try {
    const primary = new OpenAIChatChoices().primary(data.choices);
    if (!primary) throw new Error("Provider returned no primary completion choice.");
    choice = OpenAIChatMessageChoiceSchema.parse(primary);
  } catch (error: unknown) {
    yield {
      type: "error",
      error: providerJsonResponseError("OpenAI-compatible", error, [key], input.abortSignal),
    };
    return;
  }
  if (isDeepSeekV4) {
    try {
      validateToolFinishReason(
        choice.finish_reason,
        choice.message.tool_calls?.length ?? 0,
      );
    } catch (error: unknown) {
      yield { type: "error", error: toError(error) };
      return;
    }
  }
  if (choice?.message?.reasoning_content) {
    yield {
      type: "thinking_delta",
      text: choice.message.reasoning_content,
    };
  }
  const jsonOutputBlank = isOfficialDeepSeek
    && input.responseFormat === "json"
    && choice.finish_reason === "stop"
    && !choice.message.content?.trim();
  if (choice?.message?.content && !jsonOutputBlank) {
    yield { type: "text_delta", text: choice.message.content };
  }
  const settledCalls = (choice.message.tool_calls ?? []).map((tc) => ({
    id: tc.id,
    name: tc.function.name,
    arguments: tc.function.arguments,
  }));
  const settledError = modelFinishReasonError(choice.finish_reason);
  if (!settledError && (!isDeepSeekV4 || choice.finish_reason)) {
    try {
      validateCompleteToolCallBatch(settledCalls);
    } catch (error: unknown) {
      yield { type: "error", error: sanitizeProviderError(error, [key]) };
      return;
    }
    for (const toolCall of settledCalls)
      yield { type: "tool_call", toolCall };
  }
  yield chatMetadata(ctx, response, data);
  const finishError = isDeepSeekV4 && !choice.finish_reason
    ? new Error("DeepSeek response did not include a finish reason.")
    : jsonOutputBlank
    ? new Error(
      "DeepSeek returned a blank JSON response. Try adding a JSON example to the prompt.",
    )
    : isDeepSeekV4
        && !choice.message.reasoning_content
        && !choice.message.content
        && !choice.message.tool_calls?.length
    ? new Error("DeepSeek returned an empty completion.")
    : modelFinishReasonError(choice.finish_reason);
  if (finishError) {
    yield {
      type: "error",
      error: normalizeProviderStreamError(
        finishError,
        [key],
        Boolean(choice.message.content || choice.message.reasoning_content),
      ),
    };
  } else {
    yield { type: "done" };
  }
}
