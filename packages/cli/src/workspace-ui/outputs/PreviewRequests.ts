import type { FilePreview } from "../browser-preview/WorkspaceDocument.js";

type Preview = (path: string, signal: AbortSignal) => Promise<FilePreview>;

/** Share concurrent reads between a message, the board and a document. Never cache completed grants. */
export function createPreviewRequests(load: Preview) {
  type Read = { controller: AbortController; consumers: number; result: Promise<FilePreview> };
  const pending = new Map<string, Read>();

  function start(path: string): Read {
    const controller = new AbortController();
    const result = load(path, controller.signal).finally(() => {
      if (pending.get(path)?.controller === controller) pending.delete(path);
    });
    const request = { controller, consumers: 0, result };
    pending.set(path, request);
    return request;
  }

  function invalidate(path: string) {
    const entry = pending.get(path);
    if (!entry) return;
    pending.delete(path);
    entry.controller.abort();
  }

  async function read(path: string, signal: AbortSignal): Promise<FilePreview> {
    signal.throwIfAborted();
    const request = pending.get(path) ?? start(path);
    request.consumers++;
    const cancelled = () => {
      if (--request.consumers === 0 && pending.get(path) === request) invalidate(path);
    };
    signal.addEventListener("abort", cancelled, { once: true });
    try {
      const result = await request.result;
      signal.throwIfAborted();
      request.controller.signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener("abort", cancelled);
    }
  }

  function clear() {
    for (const path of pending.keys()) invalidate(path);
  }
  return { read, clear, invalidate };
}
