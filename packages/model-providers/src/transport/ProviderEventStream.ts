import { ProviderSseParser, type ProviderSseFrame } from "./ProviderSseParser.js";

/** Read one SSE response. Idle time counts only while waiting for the next bytes. */
export async function* readProviderFrames(
  response: Response,
  options: { signal?: AbortSignal; idleTimeoutMs?: number; maxTotalChars?: number },
): AsyncGenerator<ProviderSseFrame> {
  const { signal, idleTimeoutMs = 60_000, maxTotalChars = 64 * 1024 * 1024 } = options;
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Response body is not readable");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parser = new ProviderSseParser(4 * 1024 * 1024, maxTotalChars);
  let timeout: DOMException | undefined;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  const cancel = () => {
    if (closed) return;
    closed = true;
    // A custom underlying source can return a pending cancellation promise.
    // Cancelling the reader already resolves its pending read.
    void reader.cancel().catch(() => undefined);
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timeout = new DOMException(
        "Stream reading timed out after " + idleTimeoutMs + " ms of inactivity.",
        "TimeoutError",
      );
      cancel();
    }, idleTimeoutMs);
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    arm();
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (timeout) throw timeout;
      if (!done && !value.byteLength) continue;
      clearTimeout(timer);
      if (done) closed = true;
      const decoded = done ? decoder.decode() : decoder.decode(value, { stream: true });
      for (const frame of parser.feed(decoded)) {
        signal?.throwIfAborted();
        yield frame;
      }
      signal?.throwIfAborted();
      if (done) return;
      arm();
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
