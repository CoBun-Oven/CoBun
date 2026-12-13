const GUARD_RETRY_MS = 200;
const IDLE_CHECK_MS = 2_000;
const FULL_RECONCILIATION_MS = 30_000;
const MAX_FAILURE_DELAY_MS = 5_000;

/** Dispatch committed queue records and reconcile when a filesystem notification is lost. */
export class DaemonQueueScheduler {
  private running = false;
  private generation = 0;
  private requested = false;
  private queued = false;
  private waiting = false;
  private timer?: NodeJS.Timeout;
  private retryAt = 0;
  private failures = 0;
  private queueFailures = 0;
  private queuePasses = 0;

  public diagnostics() {
    return {
      queuePasses: this.queuePasses,
      queueFailures: this.queueFailures,
      consecutiveFailures: this.failures,
    };
  }
  private lastRevision?: string;
  private lastPassAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly getRevision: () => string,
    private readonly dispatch: () => boolean,
  ) {}

  public start(): void {
    this.running = true;
    this.wake();
  }

  public stop(): void {
    this.running = false;
    this.generation++;
    this.queued = false;
    this.retryAt = 0;
    this.failures = 0;
    this.waiting = false;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Coalesce known arrivals and freed runner slots into one scheduling pass. */
  public wake(): void {
    this.requested = true;
    this.queue();
  }

  private queue(): void {
    if (!this.running || this.queued || performance.now() < this.retryAt) return;
    this.queued = true;
    const generation = this.generation;
    queueMicrotask(() => {
      if (generation !== this.generation) return;
      this.queued = false;
      if (this.running && performance.now() >= this.retryAt) this.reconcile(generation);
    });
  }

  private reconcile(generation: number): void {
    let delay = IDLE_CHECK_MS;
    try {
      const revision = this.getRevision();
      if (generation !== this.generation) return;
      const now = performance.now();
      if (
        this.requested || this.waiting || revision !== this.lastRevision
        || now - this.lastPassAt >= FULL_RECONCILIATION_MS
      ) {
        this.requested = false;
        const waiting = this.dispatch();
        this.queuePasses++;
        if (generation !== this.generation) return;
        this.waiting = waiting;
        this.lastRevision = revision;
        this.lastPassAt = now;
      }
      this.failures = 0;
      this.retryAt = 0;
      if (this.waiting) delay = GUARD_RETRY_MS;
    } catch {
      if (generation !== this.generation) return;
      this.requested = true;
      this.queueFailures++;
      this.failures++;
      delay = Math.min(MAX_FAILURE_DELAY_MS, GUARD_RETRY_MS * 2 ** Math.min(5, this.failures - 1));
      this.retryAt = performance.now() + delay;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (generation !== this.generation) return;
      this.retryAt = 0;
      this.queue();
    }, delay);
    this.timer.unref();
  }
}
