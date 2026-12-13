import type { ServerResponse } from "node:http";

/** Read an HTTP response without allowing an untrusted peer to exhaust memory. */
export async function readResponseTextWithinLimit(
  response: Response,
  maxBytes: number,
  label = "HTTP response",
  idleTimeoutMs?: number,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) {
    await response.body?.cancel().catch(() => undefined);
    signal.throwIfAborted();
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error("HTTP response byte limit must be a positive integer.");
  }
  if (idleTimeoutMs !== undefined && (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs <= 0))
    throw Error("HTTP response idle timeout must be a positive integer.");
  const declaredLength = Number(response.headers?.get?.("content-length"));
  if (
    Number.isFinite(declaredLength)
    && declaredLength >= 0
    && declaredLength > maxBytes
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`${label} exceeded the ${maxBytes}-byte limit.`);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    if (typeof response.text !== "function") return "";
    const fallback = await response.text();
    signal?.throwIfAborted();
    if (new TextEncoder().encode(fallback).byteLength > maxBytes) {
      throw new Error(`${label} exceeded the ${maxBytes}-byte limit.`);
    }
    return fallback;
  }
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let completed = false;
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  if (idleTimeoutMs !== undefined)
    timer = setTimeout(() => {
      timedOut = true;
      void reader.cancel().catch(() => {});
    }, idleTimeoutMs);
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      const next = await reader.read();
      signal?.throwIfAborted();
      if (timedOut)
        throw new DOMException(label + " timed out waiting for response bytes.", "TimeoutError");
      if (next.done) {
        completed = true;
        break;
      }
      if (next.value.byteLength > maxBytes - totalBytes) {
        throw new Error(`${label} exceeded the ${maxBytes}-byte limit.`);
      }
      chunks.push(next.value);
      totalBytes += next.value.byteLength;
      if (next.value.byteLength) timer?.refresh();
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    if (!completed && !timedOut && !signal?.aborted) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(combined);
}

/** Parse a size-bounded JSON response. Schema validation remains the caller's job. */
export async function readResponseJsonWithinLimit(
  response: Response,
  maxBytes: number,
  label = "HTTP JSON response",
  idleTimeoutMs?: number,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!response.body && typeof response.json === "function") {
    signal?.throwIfAborted();
    const value = (await response.json()) as unknown;
    signal?.throwIfAborted();
    const serialized = JSON.stringify(value);
    if (new TextEncoder().encode(serialized).byteLength > maxBytes) {
      throw new Error(`${label} exceeded the ${maxBytes}-byte limit.`);
    }
    return value;
  }
  return JSON.parse(
    await readResponseTextWithinLimit(response, maxBytes, label, idleTimeoutMs, signal),
  ) as unknown;
}

/**
 * Write one ordered HTTP frame. When backpressured, return a disposer for this
 * write only. The HTTP layer can miss drain even after the socket has flushed.
 * Let either signal release the producer once, never while bytes remain queued.
 */
export function writeHttpFrame(
  response: ServerResponse,
  frame: string,
  resume: () => void,
  disconnect: () => void,
): (() => void) | undefined {
  let pending = false;
  let fallback: NodeJS.Immediate | undefined;
  function dispose() {
    pending = false;
    clearTimeout(timeout);
    clearImmediate(fallback);
    response.off("drain", drained);
  }
  function drained() {
    if (!pending) return;
    dispose();
    if (!response.destroyed && !response.writableEnded) resume();
  }
  function failed() {
    if (!pending) return;
    dispose();
    disconnect();
  }
  const writable = response.write(frame, error => {
    if (!pending) return;
    if (error) return failed();
    // Drain may already be queued. Yield first and inspect the actual socket
    // instead of the response's potentially stale writableNeedDrain flag.
    fallback = setImmediate(() => {
      if (!pending) return;
      const socket = response.socket;
      if (socket && !socket.destroyed && !socket.writableNeedDrain && response.writableLength === 0)
        drained();
    });
  });
  if (writable) return;
  const timeout = setTimeout(failed, 30_000);
  timeout.unref();
  pending = true;
  response.once("drain", drained);
  return dispose;
}
