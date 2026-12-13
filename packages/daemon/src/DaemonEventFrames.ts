import { z } from "zod";
import {
  DaemonEventSchema,
  DaemonTaskIdSchema,
  type DaemonEvent,
  type DaemonEventPage,
  type DaemonTaskId,
} from "./DaemonProtocol.js";

const ResyncSchema = z.object({ taskId: DaemonTaskIdSchema }).strict();
const MAX_FRAME_BYTES = 128 * 1024;
export type DaemonStreamEvent = DaemonEvent | { type: "resync_required"; taskId: DaemonTaskId };
export const EVENT_HEARTBEAT_MS = 15_000;
export const STREAM_END = ": cobun-task-end";

/** Only transport failures can be retried. Schema errors and consumer exceptions propagate. */
export class DaemonStreamInterrupted extends Error {}

function parseFrame(frame: string, taskId: DaemonTaskId) {
  if (frame === STREAM_END) return STREAM_END;
  const lines = frame.split("\n");
  const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart())
    .join("\n");
  if (!data) return;
  const raw: unknown = JSON.parse(data);
  const name = lines.find(line => line.startsWith("event:"))?.slice(6).trim();
  if (name === "resync_required") {
    const control = ResyncSchema.safeParse(raw);
    if (control.success) {
      if (control.data.taskId !== taskId) throw Error("Daemon stream returned a different task.");
      return { type: "resync_required", taskId } as const;
    }
  }
  const event = DaemonEventSchema.parse(raw);
  if (event.taskId !== taskId) throw Error("Daemon stream returned a different task.");
  return event;
}

/** Only a blank-line-delimited frame is acknowledged, including at end of input. */
export async function* readDaemonFrames(
  response: Response,
  taskId: DaemonTaskId,
  { maxBytes = Infinity, idleMs = EVENT_HEARTBEAT_MS * 3, signal }: {
    maxBytes?: number;
    idleMs?: number;
    signal?: AbortSignal;
  } = {},
) {
  if (
    response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase()
    !== "text/event-stream"
  ) {
    await response.body?.cancel();
    throw Error("Daemon returned an unexpected event stream content type.");
  }
  if (!response.body) throw new DaemonStreamInterrupted("Daemon event response has no body.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let buffer = "";
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    for (;;) {
      // Time only the transport read. A slow consumer must never lose its cursor.
      let chunk;
      let stalled = false;
      const timer = setTimeout(() => {
        stalled = true;
        cancel();
      }, idleMs);
      try {
        chunk = await reader.read();
      } catch (cause) {
        throw new DaemonStreamInterrupted("Daemon event connection was interrupted.", { cause });
      } finally {
        clearTimeout(timer);
      }
      signal?.throwIfAborted();
      if (stalled) throw new DaemonStreamInterrupted("Daemon event stream missed its heartbeat.");
      if (chunk.done) {
        if (buffer.length || decoder.decode().length)
          throw new DaemonStreamInterrupted("Daemon event frame was interrupted.");
        return;
      }
      bytes += chunk.value.length;
      if (bytes > maxBytes) throw Error("Daemon response exceeds the client limit.");
      const frames = (buffer + decoder.decode(chunk.value, { stream: true })).replace(/\r\n/g, "\n")
        .split("\n\n");
      buffer = frames.pop()!;
      for (const frame of frames) {
        signal?.throwIfAborted();
        if (Buffer.byteLength(frame) > MAX_FRAME_BYTES)
          throw Error("Daemon SSE frame exceeds the client limit.");
        const parsed = parseFrame(frame, taskId);
        if (parsed) yield parsed;
      }
      if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES)
        throw Error("Daemon SSE frame exceeds the client limit.");
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Resume bounded replay pages up to the original journal head, even if a runner keeps writing. */
export async function readDaemonReplay(
  id: DaemonTaskId,
  query: { after: number; limit: number },
  maxBytes: number,
  fetchPage: (after: number, limit: number) => Promise<Response>,
  signal?: AbortSignal,
): Promise<DaemonEventPage> {
  const events: DaemonEvent[] = [];
  let resyncRequired = false;
  let through: number | undefined;
  let retries = 0;
  for (;;) {
    const after = query.after + events.length;
    const response = await fetchPage(after, (through ?? query.after + query.limit) - after);
    const header = response.headers.get("X-CoBun-Event-Through");
    if (header !== null || through !== undefined) {
      const target = Number(header);
      if (
        header === null || !/^(0|[1-9][0-9]{0,3})$/.test(header)
        || target > query.after + query.limit
        || (through !== undefined && target !== through)
      ) {
        await response.body?.cancel();
        throw Error("Invalid daemon replay boundary.");
      }
      through = target;
    }
    if (through !== undefined && through < after) {
      await response.body?.cancel();
      resyncRequired = true;
      break;
    }
    try {
      let ended = false;
      for await (const event of readDaemonFrames(response, id, { maxBytes, signal })) {
        if (event === STREAM_END) {
          ended = true;
          break;
        }
        if (!("sequence" in event) || event.sequence !== query.after + events.length + 1) {
          resyncRequired = true;
          break;
        }
        if (events.length >= query.limit || (through !== undefined && event.sequence > through))
          throw Error("Daemon replay exceeded the requested page size.");
        events.push(event);
      }
      if (resyncRequired) break;
      if (!ended && (through !== undefined || response.headers.get("X-CoBun-Event-End") === "1"))
        throw new DaemonStreamInterrupted("Daemon replay closed before the page was complete.");
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof DaemonStreamInterrupted) || through === undefined || retries++ >= 2)
        throw error;
      // Revalidate the last frame when only the closing marker was lost. An
      // incomplete frame has not been appended and will be read from its start.
      if (events.length && query.after + events.length === through) events.pop();
      if (query.after + events.length >= through) throw error;
      continue;
    }
    if (through === undefined || query.after + events.length === through) break;
    if (query.after + events.length <= after)
      throw new DaemonStreamInterrupted("Daemon replay did not advance.");
  }
  return {
    events,
    resyncRequired,
    ...(events[0] ? { firstSequence: events[0].sequence } : {}),
    ...(events.at(-1) ? { lastSequence: events.at(-1)!.sequence } : {}),
  };
}
