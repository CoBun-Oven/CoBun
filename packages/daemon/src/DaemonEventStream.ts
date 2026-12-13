import { writeHttpFrame } from "@cobun-oven/shared";
import { EVENT_HEARTBEAT_MS, STREAM_END } from "./DaemonEventFrames.js";
import type { ServerResponse } from "node:http";
import type { DaemonStore } from "./DaemonStore.js";
import type { DaemonEvent, DaemonTaskId } from "./DaemonProtocol.js";

function frame(event: DaemonEvent): string {
  return `id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** One bounded replay request or live follower, with a cursor owned by this connection. */
export class DaemonEventStream {
  private timer?: NodeJS.Timeout;
  private cancelDrain?: () => void;
  private closed = false;
  private after: number;
  private pending: DaemonEvent[] = [];
  private snapshotEnd?: number;
  private sentBytes = 0;
  private resyncAfterPage = false;

  constructor(
    private readonly store: DaemonStore,
    private readonly id: DaemonTaskId,
    private readonly response: ServerResponse,
    private readonly query: { after: number; limit: number; follow: boolean; pageBytes?: number },
    private readonly onClose: () => void,
  ) {
    this.after = query.after;
  }

  public get following(): boolean {
    return this.query.follow;
  }

  public start(): void {
    this.response.once("close", this.close);
    if (this.query.follow) {
      this.timer = setInterval(() => this.refresh(undefined, true), EVENT_HEARTBEAT_MS);
      this.timer.unref();
    }
    this.refresh(undefined, true);
  }

  public readonly close = (): void => {
    if (this.closed) return;
    this.closed = true;
    this.pending = [];
    clearInterval(this.timer);
    this.cancelDrain?.();
    this.response.off("close", this.close);
    this.onClose();
    if (this.cancelDrain && !this.response.destroyed) this.response.destroy();
    else if (!this.response.destroyed && !this.response.writableEnded) this.response.end();
  };

  private readonly drain = (): void => {
    this.cancelDrain = undefined;
    this.refresh();
  };

  private resync(): void {
    try {
      this.response.end(`event: resync_required\ndata: ${JSON.stringify({ taskId: this.id })}\n\n`);
    } catch {
      this.response.destroy();
    } finally {
      this.close();
    }
  }

  /** Local appends can be forwarded directly. Coalesced notifications replay the durable journal. */
  public refresh(event?: DaemonEvent, heartbeat = false): void {
    if (this.closed || this.cancelDrain) return;
    try {
      if (event?.sequence === this.after + 1 && !this.pending.length) {
        this.send(event);
        if (this.cancelDrain || event.type !== "daemon_task_terminal") return;
      }
      for (;;) {
        while (this.pending.length) {
          this.send(this.pending.shift()!);
          if (this.closed || this.cancelDrain) return;
        }
        if (this.resyncAfterPage) return this.resync();
        const task = this.store.getTask(this.id);
        if (!task || this.after > task.eventCount) return this.resync();
        if (!this.query.follow)
          this.snapshotEnd ??= Math.min(task.eventCount, this.query.after + this.query.limit);
        const end = this.snapshotEnd ?? task.eventCount;
        if (this.after === end) {
          if (task.eventsTruncated && this.after === task.eventCount) return this.resync();
          if (!this.query.follow || (task.state !== "running" && task.state !== "queued")) {
            this.response.write(STREAM_END + "\n\n");
            return this.close();
          }
          if (heartbeat) this.write(": heartbeat\n\n");
          return;
        }
        const page = this.store.readEvents(
          this.id,
          this.after,
          Math.min(32, end - this.after, this.query.limit),
        );
        if (!page.events.length) return this.resync();
        this.pending = page.events;
        this.resyncAfterPage = page.resyncRequired;
      }
    } catch {
      // The committed prefix cannot be replayed. The task record remains independently inspectable.
      if (!this.response.destroyed && !this.response.writableEnded) return this.resync();
      this.close();
    }
  }

  private send(event: DaemonEvent): void {
    const wire = frame(event);
    if (!this.query.follow && this.query.pageBytes) {
      const bytes = Buffer.byteLength(wire);
      // Leave room for the closing marker or a resync frame. A single oversized
      // record is rejected by the client's normal response limit.
      if (this.sentBytes && this.sentBytes + bytes + 256 > this.query.pageBytes) {
        this.response.end(STREAM_END + "\n\n");
        this.close();
        return;
      }
      this.sentBytes += bytes;
    }
    this.write(wire);
    this.after = event.sequence;
  }

  private write(text: string): void {
    this.cancelDrain = writeHttpFrame(this.response, text, this.drain, this.close);
  }
}
