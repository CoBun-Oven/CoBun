import { z } from "zod";
import { validateCompleteToolCallBatch } from "../ToolArguments.js";
import {
  modelFinishReasonError,
  normalizeProviderStreamError,
  providerJsonResponseError,
} from "../transport/ProviderErrors.js";
import { readProviderJsonResponse } from "../transport/ProviderHttp.js";
import { messagesUsageReceipt } from "../transport/ProviderUsageReceipt.js";
import { type ModelEvent } from "../types.js";
import { readAnthropicContentBlock } from "./AnthropicMessageBlocks.js";
import {
  type MessagesContext,
  AnthropicMessageResponseSchema,
  AnthropicResponseContentSchema,
  validateToolStopReason,
  messagesMetadata,
} from "./AnthropicMessagesProtocol.js";

/** Validate JSON content and stop reasons before releasing tool calls. */
export async function* readMessagesResponse(
  ctx: MessagesContext,
  response: Response,
): AsyncGenerator<ModelEvent> {
  const { input, key, request: { deepSeekSemantics } } = ctx;
  let data: z.infer<typeof AnthropicMessageResponseSchema>;
  try {
    data = AnthropicMessageResponseSchema.parse(
      await readProviderJsonResponse(response, ctx.timeoutMs, input.abortSignal),
    );
  } catch (error: unknown) {
    yield {
      type: "error",
      error: providerJsonResponseError("Anthropic-compatible", error, [key], input.abortSignal),
    };
    return;
  }
  yield* messagesMetadata(ctx, response, data);
  const receipt = messagesUsageReceipt(data.usage, deepSeekSemantics);
  if (receipt) yield { type: "usage", usage: receipt, final: true };
  let content: ReturnType<typeof readAnthropicContentBlock>[];
  try {
    content = AnthropicResponseContentSchema.parse(data.content).map(readAnthropicContentBlock);
    if (data.stop_reason && !modelFinishReasonError(data.stop_reason)) {
      const calls = content.flatMap(block =>
        block.type === "tool_use"
          ? [{ id: block.id, name: block.name, arguments: JSON.stringify(block.input) }]
          : []
      );
      validateToolStopReason(data.stop_reason, calls.length);
      validateCompleteToolCallBatch(calls);
    }
  } catch (error: unknown) {
    yield {
      type: "error",
      error: providerJsonResponseError("Anthropic-compatible", error, [key], input.abortSignal),
    };
    return;
  }
  const finishError = !data.stop_reason
    ? new Error("Anthropic response did not include a stop reason.")
    : modelFinishReasonError(data.stop_reason);
  const stoppedForTools = data.stop_reason === "tool_use";
  for (const [blockIndex, block] of content.entries()) {
    if (block.type === "text") {
      yield { type: "text_delta", text: block.text, blockIndex };
    } else if (block.type === "thinking") {
      yield {
        type: "thinking_delta",
        text: block.thinking,
        ...(block.signature ? { signature: block.signature } : {}),
        blockIndex,
      };
    } else if (block.type === "redacted_thinking" && !deepSeekSemantics && !finishError) {
      yield { ...block, blockIndex };
    } else if (block.type === "tool_use" && stoppedForTools) {
      yield {
        type: "tool_call",
        blockIndex,
        toolCall: {
          id: block.id,
          name: block.name,
          arguments: JSON.stringify(block.input),
        },
      };
    }
  }
  if (finishError) {
    yield {
      type: "error",
      error: normalizeProviderStreamError(
        finishError,
        [key],
        content.some((block) => block.type === "text" || block.type === "thinking"),
      ),
    };
  } else {
    yield { type: "done" };
  }
}
