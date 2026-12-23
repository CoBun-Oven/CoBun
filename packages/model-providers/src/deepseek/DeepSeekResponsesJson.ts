import { validateCompleteToolCallBatch } from "../ToolArguments.js";
import { normalizeProviderStreamError, ProviderError } from "../transport/ProviderErrors.js";
import { readProviderJsonResponse } from "../transport/ProviderHttp.js";
import { responsesUsageReceipt } from "../transport/ProviderUsageReceipt.js";
import { type ModelChatInput, type ModelEvent } from "../types.js";
import {
  ResponsesEnvelopeSchema,
  DeepSeekResponseSchema,
  type ResponsesOutputItem,
  responseMetadata,
  terminalResponseError,
  toolCallFromItem,
  type DeepSeekResponsesTransportOptions,
} from "./DeepSeekResponsesProtocol.js";

function textFromItem(item: ResponsesOutputItem): string {
  if (typeof item.content === "string") return item.content;
  return (item.content ?? [])
    .filter((part) => part.type === "output_text" || part.type === "refusal")
    .map((part) => part.text ?? part.refusal ?? "")
    .join("");
}

function reasoningFromItem(item: ResponsesOutputItem): string {
  const summary = item.summary?.filter(part => part.type === "summary_text").map(part =>
    part.text ?? ""
  ).join("");
  if (summary) return summary;
  if (typeof item.content === "string") return item.content;
  return (item.content ?? [])
    .filter((part) => part.type === "reasoning_text")
    .map((part) => part.text ?? "")
    .join("");
}

export async function* parseNonStreamingResponse(
  input: ModelChatInput,
  options: DeepSeekResponsesTransportOptions,
  response: Response,
): AsyncIterable<ModelEvent> {
  const envelope = ResponsesEnvelopeSchema.parse(
    await readProviderJsonResponse(response, options.runtime.streamTimeoutMs, input.abortSignal),
  );
  const receipt = responsesUsageReceipt(envelope.usage);
  if (receipt) yield { type: "usage", usage: receipt, final: true };
  yield responseMetadata(
    input,
    options.profile,
    envelope,
    response.headers.get("x-request-id") ?? undefined,
    options.official !== false,
  );
  const data = DeepSeekResponseSchema.parse(envelope);
  let emittedOutput = false;
  const error = terminalResponseError(data, options.apiKey);
  const settledCalls = error
    ? []
    : data.output.flatMap((item) => {
      const call = toolCallFromItem(item);
      return call ? [call] : [];
    });
  validateCompleteToolCallBatch(settledCalls);
  for (const item of data.output) {
    if (item.type === "reasoning") {
      const text = reasoningFromItem(item);
      if (text) {
        emittedOutput = true;
        yield { type: "thinking_delta", text };
      }
    } else if (item.type === "message") {
      const text = textFromItem(item);
      if (text) {
        emittedOutput = true;
        yield { type: "text_delta", text };
      }
    } else if (!error) {
      const toolCall = toolCallFromItem(item);
      if (toolCall) {
        emittedOutput = true;
        yield { type: "tool_call", toolCall };
      }
    }
  }
  if (error)
    yield {
      type: "error",
      error: normalizeProviderStreamError(
        error,
        [options.apiKey],
        emittedOutput,
      ),
    };
  else if (!emittedOutput) {
    yield {
      type: "error",
      error: new ProviderError(
        "EMPTY_RESPONSE",
        "DeepSeek Responses API returned an empty response.",
      ),
    };
  } else yield { type: "done" };
}
