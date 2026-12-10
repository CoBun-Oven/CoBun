import type { ServerResponse } from "node:http";
import type { DaemonStore } from "./DaemonStore.js";
import type { DaemonEvent, DaemonTaskId } from "./DaemonProtocol.js";

function frame(event: DaemonEvent): string {
  return `id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** One bounded replay request or live follower, with a cursor owned by this connection. */
export class DaemonEventStream {
  private timer?: NodeJS.Timeout;
  private closed = false;
  private waitingForDrain = false;
  private after: number;
  private pending: DaemonEvent[] = [];

  constructor(
    private readonly store: DaemonStore,
    private readonly id: DaemonTaskId,
    private readonly response: ServerResponse,
    private readonly query: { after: number; limit: number; follow: boolean },
    private readonly onClose: () => void,
  ) {
    this.after = query.after;
  }

  public start(): void {
    this.response.once("close", this.close);
    if (this.query.follow) {
      this.timer = setInterval(() => this.refresh(), 15_000);
      this.timer.unref();
    }
    this.refresh();
  }

  public readonly close = (): void => {
    if (this.closed) return;
    this.closed = true;
    this.pending = [];
    clearInterval(this.timer);
    this.response.off("drain", this.drain);
    this.response.off("close", this.close);
    this.onClose();
    if (!this.response.destroyed && !this.response.writableEnded) this.response.end();
  };

  private readonly drain = (): void => {
    this.waitingForDrain = false;
    this.refresh();
  };

  /** A local notification avoids re-reading the journal when the next event is contiguous. */
  public refresh(event?: DaemonEvent): void {
    if (this.closed || this.waitingForDrain) return;
    try {
      if (event?.sequence === this.after + 1 && this.pending.length === 0) {
        this.send(event);
        if (event.type !== "daemon_task_terminal" || this.waitingForDrain) return;
      }
      const task = this.store.getTask(this.id);
      if (!task) return this.close();
      if (task.eventCount !== this.after || !this.query.follow || this.pending.length) {
        do {
          if (this.pending.length === 0) {
            const page = this.store.readEvents(
              this.id,
              this.after,
              this.query.follow ? 200 : this.query.limit,
            );
            if (page.resyncRequired) {
              this.response.write(
                `event: resync_required\ndata: ${JSON.stringify({ taskId: this.id })}\n\n`,
              );
              return this.close();
            }
            if (!page.events.length) break;
            this.pending = page.events;
          }
          while (this.pending.length) {
            this.send(this.pending.shift()!);
            if (this.waitingForDrain) return;
          }
          if (!this.query.follow) break;
        } while (this.after < task.eventCount);
      } else if (!event) {
        this.response.write(": heartbeat\n\n");
      }
      if (!this.query.follow || (task.state !== "queued" && task.state !== "running")) this.close();
    } catch {
      this.response.destroy();
      this.close();
    }
  }

  private send(event: DaemonEvent): void {
    const writable = this.response.write(frame(event));
    this.after = event.sequence;
    if (!writable && this.query.follow) {
      this.waitingForDrain = true;
      this.response.once("drain", this.drain);
    }
  }
}
