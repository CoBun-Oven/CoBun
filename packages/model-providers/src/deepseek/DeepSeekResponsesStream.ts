import { createHash } from "node:crypto";
import { z } from "zod";
import { MAX_TOOL_ARGUMENT_CHARS, validateCompleteToolCallBatch } from "../ToolArguments.js";
import { normalizeProviderStreamError, ProviderError } from "../transport/ProviderErrors.js";
import { readProviderFrames } from "../transport/ProviderEventStream.js";
import { responsesUsageReceipt } from "../transport/ProviderUsageReceipt.js";
import { type ModelChatInput, type ModelEvent, type CoBunToolCall } from "../types.js";
import {
  DeepSeekResponsesOutput,
  responsesDisplayPart,
  type ResponsesItemSlot,
} from "./DeepSeekResponsesOutput.js";
import {
  ResponsesContentPartSchema,
  ResponsesOutputItemSchema,
  DeepSeekResponseSchema,
  ResponsesStreamEventSchema,
  responseMetadata,
  terminalResponseError,
  toolCallFromItem,
  type DeepSeekResponsesTransportOptions,
} from "./DeepSeekResponsesProtocol.js";

const MAX_STREAM_TOOL_CALLS = 1000;
interface ToolSnapshot {
  name?: string;
  call_id?: string;
  arguments?: string;
}

interface PendingTool {
  name?: string;
  callId?: string;
  length: number;
  finalized?: string;
}

/** Deltas may be partial. Bind only declared identities and finalized arguments,
 * without retaining a second copy of every tool payload. */
function trackTool(
  pending: Map<ResponsesItemSlot, PendingTool>,
  key: ResponsesItemSlot,
  snapshot: ToolSnapshot,
  phase: "added" | "delta" | "done",
): void {
  const previous = pending.get(key);
  if (!previous && pending.size >= MAX_STREAM_TOOL_CALLS)
    throw new Error("DeepSeek Responses stream returned too many tool calls.");
  const tool = previous ?? { length: 0 };
  const { name, call_id: callId, arguments: args } = snapshot;
  if (
    (tool.name && name && tool.name !== name) || (tool.callId && callId && tool.callId !== callId)
  )
    throw new ProviderError("MALFORMED_RESPONSE", "DeepSeek Responses changed a tool's identity.");
  if (name) tool.name = name;
  if (callId) tool.callId = callId;
  if (phase === "delta" && (key.complete || tool.finalized))
    throw new ProviderError(
      "MALFORMED_RESPONSE",
      "DeepSeek Responses returned tool argument deltas after finalization.",
    );
  if (args !== undefined) {
    tool.length = phase === "delta" ? tool.length + args.length : args.length;
    if (tool.length > MAX_TOOL_ARGUMENT_CHARS)
      throw new Error("DeepSeek returned oversized JSON tool arguments.");
    if (phase === "done") {
      const digest = createHash("sha256").update(args, "utf16le").digest("hex");
      if (tool.finalized && tool.finalized !== digest)
        throw new ProviderError(
          "MALFORMED_RESPONSE",
          "DeepSeek Responses changed finalized tool arguments.",
        );
      tool.finalized = digest;
    }
  }
  pending.set(key, tool);
}

function projectResponsesEvent(
  output: DeepSeekResponsesOutput,
  type: string,
  event: z.infer<typeof ResponsesStreamEventSchema>,
  pending: Map<ResponsesItemSlot, PendingTool>,
): boolean {
  const summary = type.startsWith("response.reasoning_summary_");
  const partIndex = (summary ? event.summary_index : event.content_index) ?? 0;
  const at = (kind: string, fallback = false) =>
    output.item(
      event.output_index ?? (fallback && !event.item_id ? 0 : undefined),
      event.item_id,
      kind,
    );
  switch (type) {
    case "response.reasoning_summary_text.delta":
    case "response.reasoning_text.delta":
    case "response.output_text.delta":
    case "response.refusal.delta": {
      if (!event.delta) return false;
      const reasoning = summary || type === "response.reasoning_text.delta";
      output.delta(
        at(reasoning ? "reasoning" : "message", true),
        partIndex,
        reasoning ? "thinking_delta" : "text_delta",
        event.delta,
      );
      return true;
    }
    case "response.reasoning_summary_text.done":
    case "response.reasoning_text.done":
    case "response.output_text.done":
    case "response.refusal.done": {
      const text = event.text ?? event.refusal;
      if (text === undefined) return false;
      const reasoning = summary || type === "response.reasoning_text.done";
      output.completePart(
        at(reasoning ? "reasoning" : "message", true),
        partIndex,
        reasoning ? "thinking_delta" : "text_delta",
        text,
      );
      return Boolean(text);
    }
    case "response.reasoning_summary_part.done":
    case "response.content_part.done": {
      if (!event.part) return false;
      const content = ResponsesContentPartSchema.parse(event.part);
      const kind = summary || content.type === "reasoning_text" ? "reasoning" : "message";
      const part = responsesDisplayPart(kind, content);
      if (!part) return false;
      output.completePart(at(kind, true), partIndex, part.type, part.text);
      return Boolean(part.text);
    }
    case "response.output_item.added":
    case "response.output_item.done": {
      if (!event.item) return false;
      const body = ResponsesOutputItemSchema.parse(event.item);
      const item = output.item(event.output_index, body.id, body.type);
      const tool = body.type === "function_call";
      if (tool)
        trackTool(pending, item, body, type === "response.output_item.done" ? "done" : "added");
      if (type === "response.output_item.done") output.completeItem(item, body);
      return tool;
    }
    case "response.function_call_arguments.delta":
      if (event.delta) trackTool(pending, at("function_call"), { arguments: event.delta }, "delta");
      return Boolean(event.delta);
    case "response.function_call_arguments.done":
      trackTool(pending, at("function_call"), event, "done");
      return true;
    default:
      return false;
  }
}

export async function* parseStreamingResponse(
  input: ModelChatInput,
  options: DeepSeekResponsesTransportOptions,
  response: Response,
): AsyncIterable<ModelEvent> {
  const pending = new Map<ResponsesItemSlot, PendingTool>();
  const output = new DeepSeekResponsesOutput();
  let terminal = false;
  let metadataEmitted = false;
  let emittedOutput = false;
  let outputStarted = false;
  let sawOutput = false;
  let projectionError: unknown;
  let responseId: string | undefined;
  let lastSequenceNumber = -1;
  const observeResponseId = (id?: string) => {
    if (id && responseId && id !== responseId) {
      throw new ProviderError(
        "MALFORMED_RESPONSE",
        "DeepSeek Responses stream changed its response ID.",
      );
    }
    responseId ??= id;
  };

  try {
    for await (const frame of readProviderFrames(response, {
      signal: input.abortSignal,
      idleTimeoutMs: options.runtime.streamTimeoutMs ?? 300_000,
    })) {
      if (!frame.data) continue;
      if (frame.data === "[DONE]")
        throw new ProviderError(
          "MALFORMED_RESPONSE",
          "DeepSeek Responses API emitted the Chat Completions [DONE] sentinel.",
        );
      const raw: unknown = JSON.parse(frame.data);
      const event = ResponsesStreamEventSchema.parse(raw);
      if (event.sequence_number !== undefined) {
        if (event.sequence_number <= lastSequenceNumber) {
          throw new ProviderError(
            "MALFORMED_RESPONSE",
            `DeepSeek Responses sequence_number must increase monotonically (received ${event.sequence_number} after ${lastSequenceNumber}).`,
          );
        }
        lastSequenceNumber = event.sequence_number;
      }
      const eventType = event.type || event.event;
      if (frame.event && frame.event !== eventType)
        throw new ProviderError(
          "MALFORMED_RESPONSE",
          "DeepSeek Responses SSE event type mismatch.",
        );
      if (!eventType)
        throw new Error("DeepSeek Responses event has no type.");

      if (eventType === "response.created" && event.response) {
        observeResponseId(event.response.id);
        if (!metadataEmitted) {
          metadataEmitted = true;
          yield responseMetadata(
            input,
            options.profile,
            event.response,
            response.headers.get("x-request-id") ?? undefined,
            options.official !== false,
          );
        }
      } else if (eventType === "error") {
        throw new Error(
          `DeepSeek Responses API error${event.code !== undefined ? ` (${event.code})` : ""}: ${
            event.message || "unknown stream error"
          }`,
        );
      } else if (
        eventType === "response.completed"
        || eventType === "response.incomplete"
        || eventType === "response.failed"
      ) {
        if (!event.response) {
          throw new Error(
            "DeepSeek Responses terminal event omitted the response object.",
          );
        }
        observeResponseId(event.response.id);
        const receipt = responsesUsageReceipt(event.response.usage);
        if (receipt) yield { type: "usage", usage: receipt, final: true };
        if (!metadataEmitted) {
          yield responseMetadata(
            input,
            options.profile,
            event.response,
            response.headers.get("x-request-id") ?? undefined,
            options.official !== false,
          );
        }
        const status = eventType.slice("response.".length);
        const error = event.response.status !== undefined && status !== event.response.status
          ? new ProviderError(
            "MALFORMED_RESPONSE",
            "DeepSeek Responses terminal event contradicts its response status.",
          )
          : terminalResponseError({ ...event.response, status }, options.apiKey);
        const finalOutput = DeepSeekResponseSchema.parse(event.response).output;
        const settledCalls: CoBunToolCall[] = [];
        if (!error) {
          if (projectionError) throw projectionError;
          output.validateTerminal(finalOutput);
          for (const [outputIndex, item] of finalOutput.entries()) {
            if (item.type !== "function_call") continue;
            const call = toolCallFromItem(item);
            if (call) settledCalls.push(call);
            if (settledCalls.length > MAX_STREAM_TOOL_CALLS)
              throw new Error("DeepSeek Responses stream returned too many tool calls.");
            const slot = output.item(outputIndex, item.id);
            if (pending.has(slot)) {
              trackTool(pending, slot, item, "done");
              pending.delete(slot);
            }
          }
          if (pending.size)
            throw new ProviderError(
              "MALFORMED_RESPONSE",
              "DeepSeek Responses terminal output omitted a proposed tool call.",
            );
          validateCompleteToolCallBatch(settledCalls);
        }
        for (const delta of output.terminalDeltas(finalOutput, !error)) {
          emittedOutput = true;
          yield delta;
        }
        for (const toolCall of settledCalls) {
          emittedOutput = true;
          yield { type: "tool_call", toolCall };
        }
        if (error)
          yield {
            type: "error",
            error: normalizeProviderStreamError(
              error,
              [options.apiKey],
              sawOutput || emittedOutput,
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
        terminal = true;
        break;
      } else if (!projectionError) {
        if (
          !outputStarted && !emittedOutput && eventType === "response.content_part.added"
          && ResponsesContentPartSchema.safeParse(event.part).data?.type === "output_text"
        ) {
          outputStarted = true;
          yield { type: "output_started" };
        }
        try {
          if (projectResponsesEvent(output, eventType, event, pending)) sawOutput = true;
          for (const delta of output.drain()) {
            emittedOutput = true;
            yield delta;
          }
        } catch (error) {
          // Stop displaying contradictory output, but retain an ensuing terminal usage receipt.
          projectionError = error;
        }
      }
    }
    if (!terminal) {
      throw new ProviderError(
        "STREAM_CLOSED",
        "DeepSeek Responses stream ended before a terminal event.",
      );
    }
  } catch (error: unknown) {
    const abortReason = input.abortSignal?.aborted ? input.abortSignal.reason : undefined;
    throw normalizeProviderStreamError(
      abortReason ?? error,
      [options.apiKey],
      sawOutput || emittedOutput || pending.size > 0,
    );
  }
}
