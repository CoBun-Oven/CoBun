import { validateUsageReceipt } from "./ProviderUsageReceipt.js";
import type { ModelEvent } from "../types.js";
import { normalizeProviderStreamError, ProviderError } from "./ProviderErrors.js";

// Only one pull is pending. Remove its listener on every settlement: racing all
// deltas against one long-lived abort promise would retain the entire stream.
function waitForPull<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    pending.then(value => {
      signal.removeEventListener("abort", stop);
      resolve(value);
    }, error => {
      signal.removeEventListener("abort", stop);
      reject(error);
    });
    if (signal.aborted) {
      signal.removeEventListener("abort", stop);
      stop();
    }
  });
}

/** Isolate late deltas even from extensions that ignore the supplied abort signal. */
async function* cancellableEvents(events: AsyncIterable<ModelEvent>, signal: AbortSignal) {
  signal.throwIfAborted();
  const iterator = events[Symbol.asyncIterator]();
  let finished = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await waitForPull(iterator.next(), signal);
      signal.throwIfAborted();
      if (result.done) {
        finished = true;
        return;
      }
      yield result.value;
    }
  } finally {
    if (!finished && iterator.return) {
      const closing = Promise.resolve().then(() => iterator.return!());
      await waitForPull(closing, signal).catch(error => {
        if (!signal.aborted) throw error;
      });
    }
  }
}

/** Commit a normalized provider response only after its completion event and clean stream close. */
export async function* readCompletedModelStream(
  events: AsyncIterable<ModelEvent>,
  signal?: AbortSignal,
): AsyncGenerator<Exclude<ModelEvent, { type: "error" }>> {
  let done = false;
  let invalidToolIds = false;
  let invalidBlock = false;
  const blockKinds = new Map<number, ModelEvent["type"]>();
  let malformedTail = false;
  const toolIds = new Set<string>();
  try {
    for await (const event of signal ? cancellableEvents(events, signal) : events) {
      if (event.type === "error") throw event.error;
      // Retain a trailing billing receipt even when the output batch is invalid.
      if (done && event.type !== "usage") {
        malformedTail = true;
        continue;
      }
      if ("blockIndex" in event && event.blockIndex !== undefined) {
        const index = event.blockIndex;
        const prior = blockKinds.get(index);
        const continuation = prior === event.type
          && (prior === "text_delta" || prior === "thinking_delta");
        if (!Number.isSafeInteger(index) || index < 0 || (prior && !continuation)) {
          invalidBlock = true;
          continue;
        }
        blockKinds.set(index, event.type);
      }
      if (event.type === "tool_call") {
        const id = event.toolCall.id;
        if (!id.trim() || toolIds.has(id)) {
          invalidToolIds = true;
          continue;
        }
        toolIds.add(id);
      }
      if (event.type === "done") done = true;
      else if (event.type === "usage") yield { ...event, usage: validateUsageReceipt(event.usage) };
      else yield event;
    }
  } catch (error) {
    signal?.throwIfAborted();
    // The consumer has not seen the withheld marker or rejected proposal.
    // Preserve this delivery evidence before its retry and billing decisions.
    if (done || invalidToolIds || invalidBlock)
      throw normalizeProviderStreamError(error, [], invalidToolIds || invalidBlock);
    throw error;
  }
  signal?.throwIfAborted();
  if (malformedTail)
    throw new ProviderError("MALFORMED_RESPONSE", "The model emitted output after completion.", {
      delivery: "uncertain",
    });
  if (!done) {
    throw new ProviderError("STREAM_CLOSED", "The model stream ended before it completed.", {
      delivery: "uncertain",
    });
  }
  if (invalidBlock)
    throw new ProviderError("MALFORMED_RESPONSE", "Invalid or conflicting response block index.", {
      delivery: "uncertain",
      partialOutput: true,
    });
  if (invalidToolIds)
    throw new ProviderError(
      "MALFORMED_RESPONSE",
      "The model returned a missing or duplicate tool call ID.",
      {
        delivery: "uncertain",
        partialOutput: true,
      },
    );
  yield { type: "done" };
}
