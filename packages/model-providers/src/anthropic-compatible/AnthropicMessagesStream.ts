import {
  modelFinishReasonError,
  normalizeProviderStreamError,
  sanitizeProviderErrorText,
  toError,
} from "../transport/ProviderErrors.js";
import { readProviderFrames } from "../transport/ProviderEventStream.js";
import {
  messagesUsageReceipt,
  type MessagesUsageFields,
} from "../transport/ProviderUsageReceipt.js";
import { type ModelEvent } from "../types.js";
import { AnthropicMessageBlocks } from "./AnthropicMessageBlocks.js";
import {
  type MessagesContext,
  AnthropicStreamEventSchema,
  AnthropicMessageDeltaSchema,
  validateToolStopReason,
  messagesMetadata,
} from "./AnthropicMessagesProtocol.js";

/** Keep block state and usage correlation local to a single Messages response. */
export async function* readMessagesStream(
  ctx: MessagesContext,
  response: Response,
): AsyncGenerator<ModelEvent> {
  const { input, key, request: { deepSeekSemantics, nativeClaude } } = ctx;
  const blocks = new AnthropicMessageBlocks();
  let reportedUsage: MessagesUsageFields | undefined;
  let finalOutputReported = false;
  let stopReason: string | null = null;
  let responseStarted = false;
  let usageUncorrelated = false;
  let streamComplete = false;
  let outputError: Error | undefined;
  const requiresMessageStop = deepSeekSemantics
    || nativeClaude;

  const takeReceipt = (provisional: boolean) => {
    const receipt = messagesUsageReceipt(
      reportedUsage,
      deepSeekSemantics,
      provisional || usageUncorrelated || !finalOutputReported || !stopReason,
    );
    reportedUsage = undefined;
    return receipt;
  };

  try {
    for await (const frame of readProviderFrames(response, {
      signal: input.abortSignal,
      idleTimeoutMs: ctx.timeoutMs,
      maxTotalChars: deepSeekSemantics ? 8 * 1024 * 1024 : undefined,
    })) {
      const rawData = frame.data;
      if (!rawData) continue;
      if (rawData === "[DONE]") {
        if (deepSeekSemantics)
          throw new Error("DeepSeek Messages stream emitted a Chat Completions sentinel.");
        continue;
      }
      const parsed = AnthropicStreamEventSchema.parse(JSON.parse(rawData));
      if (parsed.type === "error" || parsed.error) {
        throw new Error(
          `Anthropic API error: ${
            sanitizeProviderErrorText(parsed.error?.message || "unknown streaming error", [key])
          }`,
        );
      }
      if (!parsed.type) throw new Error("Anthropic SSE frame had no event type.");
      if (deepSeekSemantics && frame.event && frame.event !== parsed.type)
        throw new Error("DeepSeek Messages SSE event type mismatch.");

      if (parsed.type === "message_start") {
        if (responseStarted) {
          outputError ??= new Error("Anthropic emitted an unexpected second message start.");
          usageUncorrelated = true;
          continue;
        }
        responseStarted = true;
        reportedUsage = parsed.message?.usage;

        yield* messagesMetadata(ctx, response, parsed.message ?? {});
      } else if (parsed.type.startsWith("content_block_")) {
        responseStarted = true;
        if (stopReason) {
          outputError ??= new Error("Anthropic emitted a content block update after stopping.");
        }
        if (outputError) continue;
        try {
          if (parsed.type === "content_block_start") {
            yield* blocks.start(parsed.index, parsed.content_block);
          } else if (parsed.type === "content_block_delta") {
            yield* blocks.delta(parsed.index, parsed.delta);
          } else if (parsed.type === "content_block_stop") {
            yield* blocks.stop(parsed.index);
          }
        } catch (error) {
          outputError = toError(error);
        }
      } else if (parsed.type === "message_delta") {
        responseStarted = true;
        if (usageUncorrelated) continue;
        if (parsed.usage) {
          reportedUsage = { ...reportedUsage, ...parsed.usage };
          if (parsed.usage.output_tokens !== undefined) finalOutputReported = true;
        }
        const delta = AnthropicMessageDeltaSchema.safeParse(parsed.delta ?? {});
        if (!delta.success) {
          outputError ??= new Error("Anthropic emitted an invalid message delta.");
        } else if (delta.data.stop_reason) {
          if (stopReason && stopReason !== delta.data.stop_reason) {
            outputError ??= new Error("Anthropic changed the message stop reason.");
          }
          stopReason ??= delta.data.stop_reason;
        }
      } else if (parsed.type === "message_stop") {
        streamComplete = true;
        break;
      }
    }
    const missingMessageStop = !streamComplete
      && (requiresMessageStop || blocks.hasTools || blocks.hasReplay);
    const receipt = takeReceipt(missingMessageStop);
    if (receipt) yield { type: "usage", usage: receipt, final: true };
    if (outputError) throw outputError;
    if (!stopReason)
      throw new Error("Anthropic-compatible stream ended before a stop reason was received.");
    if (missingMessageStop)
      throw new Error("Anthropic-compatible stream ended before message_stop.");
    yield* blocks.finish();

    const finishError = modelFinishReasonError(stopReason);
    if (finishError) throw finishError;
    const calls = blocks.tools();
    validateToolStopReason(stopReason, calls.length);
    if (!deepSeekSemantics) yield* blocks.replayBlocks();
    yield* calls;
    yield { type: "done" };
  } catch (error: unknown) {
    const receipt = takeReceipt(true);
    if (receipt) yield { type: "usage", usage: receipt, final: true };

    const abortReason = input.abortSignal?.aborted ? input.abortSignal.reason : undefined;
    yield {
      type: "error",
      error: normalizeProviderStreamError(
        abortReason ?? error,
        [key],
        blocks.hasOutput,
      ),
    };
  }
}
