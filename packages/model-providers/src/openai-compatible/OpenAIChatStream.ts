import {
  modelFinishReasonError,
  normalizeProviderStreamError,
  sanitizeProviderErrorText,
  toError,
} from "../transport/ProviderErrors.js";
import { readProviderFrames } from "../transport/ProviderEventStream.js";
import { chatUsageReceipt, type ChatUsageFields } from "../transport/ProviderUsageReceipt.js";
import { type ModelEvent } from "../types.js";
import {
  OpenAIChatChoices,
  OpenAIChatDeltaChoiceSchema,
  OpenAIChatEnvelopeSchema,
  OpenAIChatIdentitySchema,
  OpenAIChatToolCalls,
  type OpenAIChatDeltaChoice,
} from "./OpenAIChatProtocol.js";
import {
  type ChatResponseContext,
  chatMetadata,
  validateToolFinishReason,
} from "./OpenAIChatResponse.js";
import { StreamingThinkParser } from "./StreamingThinkParser.js";

/** Interpret Chat choice, finish, tool and usage events from bounded frames. */
export async function* readChatStream(
  ctx: ChatResponseContext,
  response: Response,
): AsyncGenerator<ModelEvent> {
  const { input, key, isOfficialDeepSeek, deepSeekV4Profile } = ctx;
  const isDeepSeekV4 = !!deepSeekV4Profile;
  const thinkParser = new StreamingThinkParser();
  const streamingTools = new OpenAIChatToolCalls();
  const choices = new OpenAIChatChoices();
  let responseId: string | undefined;
  let primaryObserved = false;
  let reportedUsage: ChatUsageFields | undefined;
  let finalUsagePublished = false;
  let hasTerminalUsage = false;
  let lastUsageOnly = false;
  let outputError: unknown;
  let finishReason: string | null = null;
  let streamComplete = false;
  let emittedOutput = false;
  const checkBlankJson = isOfficialDeepSeek && input.responseFormat === "json";
  let hasNonBlankJson = false;
  let metadataEmitted = false;

  try {
    for await (const frame of readProviderFrames(response, {
      signal: input.abortSignal,
      idleTimeoutMs: ctx.timeoutMs,
      maxTotalChars: isDeepSeekV4 ? 8 * 1024 * 1024 : undefined,
    })) {
      const rawData = frame.data;
      if (!rawData) continue;
      if (rawData === "[DONE]") {
        streamComplete = true;
        break;
      }
      let accumulatedText = "";
      let accumulatedThinking = "";
      try {
        const raw: unknown = JSON.parse(rawData);
        const { id } = OpenAIChatIdentitySchema.parse(raw);
        if (id && responseId && id !== responseId) {
          outputError ??= new Error("OpenAI-compatible stream changed its response ID.");
          continue;
        }
        const parsed = OpenAIChatEnvelopeSchema.parse(raw);
        if (id) responseId = id;
        let choice: OpenAIChatDeltaChoice | undefined;
        if (!outputError) {
          try {
            const primary = choices.primary(parsed.choices);
            if (primary) choice = OpenAIChatDeltaChoiceSchema.parse(primary);
          } catch (error) {
            outputError = error;
          }
        }
        const usageOnly = parsed.choices === undefined
          || (Array.isArray(parsed.choices) && parsed.choices.length === 0);
        if (parsed.usage && !finalUsagePublished) {
          const snapshot = chatUsageReceipt(parsed.usage);
          if (snapshot) {
            reportedUsage = snapshot.incomplete
              ? { ...reportedUsage, ...parsed.usage }
              : parsed.usage;
            // A usage-only frame is request-level, unlike a frame carrying
            // only non-primary choices. Gateways may also attach a fallback
            // receipt to the finishing primary choice.
            hasTerminalUsage = !choices.alternativesPending
              && Boolean(finishReason || choice?.finish_reason);
            lastUsageOnly = usageOnly;
          }
          if (usageOnly && hasTerminalUsage && snapshot) {
            const receipt = chatUsageReceipt(reportedUsage);
            if (receipt && !receipt.incomplete) {
              finalUsagePublished = true;
              reportedUsage = undefined;
              yield { type: "usage", usage: receipt, final: true };
            }
          }
        }
        if (!metadataEmitted) {
          metadataEmitted = true;
          yield chatMetadata(ctx, response, parsed);
        }
        if (parsed.error) {
          throw new Error(
            `DeepSeek API error: ${sanitizeProviderErrorText(parsed.error.message, [key])}`,
          );
        }
        if (outputError || !choice) continue;
        primaryObserved = true;
        if (finishReason) {
          if (
            choice.delta?.content || choice.delta?.reasoning_content
            || choice.delta?.tool_calls?.length
            || (choice.finish_reason && choice.finish_reason !== finishReason)
          ) outputError = new Error("Provider emitted a choice update after finishing.");
          // Drain accounting frames even when the output batch must be rejected.
          continue;
        }
        if (choice.finish_reason) {
          finishReason = choice.finish_reason;
        }

        let content = choice.delta?.content;
        if (checkBlankJson && content && !hasNonBlankJson) {
          if (content.trim()) hasNonBlankJson = true;
          else content = undefined;
        }
        if (content) {
          emittedOutput = true;
          if (isDeepSeekV4) {
            accumulatedText += content;
          } else {
            const parsedEvents = thinkParser.feed(content);
            for (const ev of parsedEvents) {
              if (ev.type === "text_delta") {
                accumulatedText += ev.text;
              } else {
                accumulatedThinking += ev.text;
              }
            }
          }
        }

        if (choice.delta?.reasoning_content) {
          emittedOutput = true;
          accumulatedThinking += choice.delta.reasoning_content;
        }

        try {
          for (const delta of choice.delta?.tool_calls ?? []) streamingTools.append(delta);
        } catch (error) {
          // Keep reading correlated usage without releasing a rejected tool batch.
          outputError = error;
        }
      } catch (error) {
        if (
          error instanceof Error
          && error.message.startsWith("DeepSeek API error:")
        ) {
          throw error;
        }
        throw new Error(
          `Invalid OpenAI-compatible SSE frame: ${
            sanitizeProviderErrorText(toError(error).message, [key])
          }`,
        );
      }
      if (accumulatedText) {
        yield { type: "text_delta", text: accumulatedText };
      }
      if (accumulatedThinking) {
        yield { type: "thinking_delta", text: accumulatedThinking };
      }
    }
    const receipt = chatUsageReceipt(
      reportedUsage,
      !(hasTerminalUsage || (streamComplete && lastUsageOnly)),
    );
    reportedUsage = undefined;
    if (receipt) yield { type: "usage", usage: receipt, final: true };
    if (outputError) throw outputError;
    if (!primaryObserved)
      throw new Error("Provider stream did not return the primary completion choice.");
    if (!isDeepSeekV4 && !streamComplete && !finishReason)
      throw Error("Provider stream ended before a completion marker or finish reason.");
    if (isDeepSeekV4 && finishReason === null) {
      throw new Error(
        "DeepSeek stream ended before a finish reason was received.",
      );
    }
    if (isDeepSeekV4 && isOfficialDeepSeek && !streamComplete) {
      throw new Error(
        "DeepSeek stream ended before the required [DONE] marker was received.",
      );
    }
    if (isDeepSeekV4) {
      validateToolFinishReason(finishReason, streamingTools.size);
      if (
        !emittedOutput && streamingTools.size === 0
        && !(checkBlankJson && finishReason === "stop")
      ) {
        throw new Error("DeepSeek returned an empty completion.");
      }
    }

    if (!isDeepSeekV4) {
      const flushed = thinkParser.flush();
      for (const ev of flushed) {
        yield { type: ev.type, text: ev.text };
      }
    }

    const finishError = checkBlankJson && finishReason === "stop" && !hasNonBlankJson
      ? new Error(
        "DeepSeek returned a blank JSON response. Try adding a JSON example to the prompt.",
      )
      : modelFinishReasonError(finishReason);
    if (!finishError) {
      for (const toolCall of streamingTools.finish()) yield { type: "tool_call", toolCall };
    }

    if (finishError) {
      yield {
        type: "error",
        error: normalizeProviderStreamError(
          finishError,
          [key],
          emittedOutput,
        ),
      };
    } else {
      yield { type: "done" };
    }
  } catch (error: unknown) {
    const receipt = chatUsageReceipt(
      reportedUsage,
      !(hasTerminalUsage || (streamComplete && lastUsageOnly)),
    );
    if (receipt) yield { type: "usage", usage: receipt, final: true };

    const abortReason = input.abortSignal?.aborted ? input.abortSignal.reason : undefined;
    const streamError = normalizeProviderStreamError(
      abortReason ?? error,
      [key],
      emittedOutput || streamingTools.size > 0,
    );
    yield {
      type: "error",
      error: streamError,
    };
  }
}
