import { type ModelChatInput, type ModelEvent, type ProviderRuntimeOptions } from "../types.js";
import {
  normalizeProviderFetchError,
  safeRequestId,
  sanitizeProviderError,
} from "./ProviderErrors.js";
import { providerSignal } from "./ProviderHttp.js";

/** Bind one logical chat to one caller signal, including protocol fallback and iterator cleanup. */
export async function* invokeProvider(
  input: ModelChatInput,
  runtime: ProviderRuntimeOptions,
  resolveKey: () => string | undefined,
  execute: (input: ModelChatInput, key: string | undefined) => AsyncIterable<ModelEvent>,
): AsyncGenerator<ModelEvent> {
  const signal = providerSignal(input.abortSignal, runtime.totalTimeoutMs);
  const secrets = Object.values(runtime.headers ?? {});
  try {
    signal?.throwIfAborted();
    const key = runtime.accessToken ? await runtime.accessToken(signal) : resolveKey();
    signal?.throwIfAborted();
    if (key) secrets.push(key);
    for await (const event of execute({ ...input, abortSignal: signal }, key)) {
      // A receipt already received still belongs to this request even if the caller stopped.
      if (event.type !== "usage") signal?.throwIfAborted();
      if (event.type === "error") throw event.error;
      if (event.type === "response_metadata") {
        yield {
          ...event,
          ...(event.providerRequestId
            ? { providerRequestId: safeRequestId(event.providerRequestId, secrets) }
            : {}),
          ...(event.resolvedModel
            ? { resolvedModel: safeRequestId(event.resolvedModel, secrets) }
            : {}),
        };
      } else yield event;
    }
  } catch (error) {
    yield {
      type: "error",
      error: signal?.aborted
        ? normalizeProviderFetchError(signal.reason, secrets, true)
        : sanitizeProviderError(error, secrets),
    };
  }
}
