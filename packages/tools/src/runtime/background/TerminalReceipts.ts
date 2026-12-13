import type { BackgroundTaskRuntimeOptions, BackgroundTaskSnapshot } from "./Contracts.js";

interface PendingReceipt {
  record: BackgroundTaskSnapshot;
  notify: boolean;
  release?: () => void;
  timer?: NodeJS.Timeout;
  persisted?: (hasOutbox: boolean) => void;
}

/** Retry a terminal write with the same identity and lease, never a second command. */
export class TerminalReceipts {
  private readonly pending = new Map<string, PendingReceipt>();
  constructor(private readonly journal: BackgroundTaskRuntimeOptions["journal"]) {}
  save(receipt: PendingReceipt): void {
    if (!this.journal) {
      receipt.release?.();
      return;
    }
    const id = receipt.record.id;
    this.pending.set(id, receipt);
    try {
      this.commit(id);
    } catch {
      this.schedule(id, 250);
    }
  }
  private commit(id: string): void {
    const item = this.pending.get(id);
    if (!item || !this.journal) return;
    const journal = this.journal(item.record.sessionId);
    journal.record({ ...item.record }, item.notify);
    this.pending.delete(id);
    clearTimeout(item.timer);
    item.persisted?.(Boolean(journal.pendingNotifications));
    item.release?.();
  }
  private schedule(id: string, delayMs: number): void {
    const item = this.pending.get(id);
    if (!item) return;
    item.timer = setTimeout(() => {
      try {
        this.commit(id);
      } catch {
        this.schedule(id, Math.min(delayMs * 2, 30000));
      }
    }, delayMs);
    item.timer.unref();
  }
  /** Uncommitted output must remain available until the original durable write succeeds. */
  hasPending(id: string): boolean {
    return this.pending.has(id);
  }
  flush(sessionId?: string): void {
    const errors: unknown[] = [];
    for (const [id, item] of this.pending) {
      if (sessionId !== undefined && sessionId !== item.record.sessionId) continue;
      try {
        this.commit(id);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length)
      throw new AggregateError(errors, "Background receipts could not be persisted.");
  }
}
