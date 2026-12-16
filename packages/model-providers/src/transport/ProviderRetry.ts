/** Bound transport retries even for callers that bypass config validation. */
export function retryLimit(value: number): number {
  return Number.isFinite(value) ? Math.min(5, Math.max(0, Math.floor(value))) : 0;
}

/** A refused connection is evidence that the server never received the POST. */
export function connectionWasNotEstablished(error: unknown): boolean {
  for (let depth = 0; depth < 4 && error && typeof error === "object"; depth++) {
    const code = "code" in error ? error.code : undefined;
    if (
      [
        "ECONNREFUSED",
        "ENOTFOUND",
        "EAI_AGAIN",
        "UND_ERR_CONNECT_TIMEOUT",
        "ENETUNREACH",
        "EHOSTUNREACH",
      ].includes(String(code))
    ) return true;
    error = "cause" in error ? error.cause : undefined;
  }
  return false;
}

/** Settle even when an injected fetch implementation ignores abort and returns headers late. */
async function requestHeaders(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  signal.throwIfAborted();
  let stop: () => void;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    const pending = fetch(url, { ...init, signal }).then(response => {
      if (signal.aborted) {
        void response.body?.cancel()?.catch(() => undefined);
        signal.throwIfAborted();
      }
      return response;
    });
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", stop!);
  }
}

/** Retry transient refusals and connection failures only when the delivery evidence permits it. */
export async function fetchWithRetry(
  url: string,
  init: RequestInit & { timeout?: number },
  maxRetries = 3,
  inspectRateLimit?: (response: Response, signal: AbortSignal) => Promise<void>,
): Promise<Response> {
  const timeoutMs = init.timeout ?? 60000;
  maxRetries = retryLimit(maxRetries);
  const post = init.method?.toUpperCase() === "POST";
  let attempt = 0;

  while (true) {
    const controller = new AbortController();
    const signal = init.signal
      ? AbortSignal.any([controller.signal, init.signal])
      : controller.signal;
    let retryResponse: Response | undefined;

    init.signal?.throwIfAborted();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    // This timer is part of the awaited request contract. Unref'ing it can
    // let a short-lived CLI exit with an unresolved top-level await when the
    // HTTP implementation has no referenced socket yet.

    try {
      const response = await requestHeaders(url, init, signal);
      if (response.ok) {
        return response;
      }

      const status = response.status;
      const isTransient = status === 429 || status === 529 || (status >= 500 && status <= 504);
      const ambiguousPost = post
        && ![429, 503, 529].includes(status);
      const retryAfter = parseRetryAfterMs(response.headers?.get?.("retry-after"));
      if (
        !isTransient || ambiguousPost || attempt >= maxRetries
        || (retryAfter !== undefined && retryAfter > MAX_RETRY_AFTER_MS)
      ) {
        return response;
      }
      // Only consume a rejection we were about to discard. A hard quota must
      // terminate here, before retrying the same request at the transport layer.
      if (status === 429 && inspectRateLimit) await inspectRateLimit(response, signal);
      retryResponse = response;
      void response.body?.cancel()?.catch(() => undefined);
    } catch (error: unknown) {
      const isExternalAbort = init.signal?.aborted;
      if (isExternalAbort) {
        throw init.signal?.reason ?? error;
      }

      const isTimeout = controller.signal.aborted;
      const unsafeRetry = post
        && !connectionWasNotEstablished(error);
      if (isTimeout) {
        if (unsafeRetry || attempt >= maxRetries) {
          throw new DOMException("Request timed out", "TimeoutError");
        }
      } else {
        if (unsafeRetry || attempt >= maxRetries) {
          throw error;
        }
      }
    } finally {
      clearTimeout(timeoutId);
    }

    attempt++;
    const delay = getRetryDelayMs(retryResponse, attempt);
    await abortableDelay(delay, init.signal);
  }
}

function abortableDelay(
  delayMs: number,
  signal?: AbortSignal | null,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const timeoutId = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    // Retry backoff is foreground work: the caller is awaiting this promise.
    // Keep the timer referenced so Node cannot silently terminate mid-retry.
    function onAbort() {
      clearTimeout(timeoutId);
      cleanup();
      reject(
        signal?.reason
          ?? new DOMException("The user aborted a request.", "AbortError"),
      );
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

const MAX_RETRY_AFTER_MS = 10000;

function getRetryDelayMs(
  response: Response | undefined,
  attempt: number,
): number {
  const retryAfter = parseRetryAfterMs(response?.headers.get("retry-after"));
  if (retryAfter !== undefined) {
    return Math.min(MAX_RETRY_AFTER_MS, retryAfter);
  }

  return Math.min(3000, Math.pow(2, attempt) * 250 + Math.random() * 250);
}

export function parseRetryAfterMs(
  value: string | null | undefined,
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Number(trimmed) * 1000;
    return Number.isFinite(ms) ? ms : undefined;
  }
  if (!/[a-z]/i.test(trimmed)) return undefined;

  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }

  return undefined;
}
