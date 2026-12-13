import { AgentTaskScheduler, type AgentTask, type AgentTaskResult } from "./AgentTaskScheduler.js";

/** One orchestration owns a sequence of batches. Resources outlive the last active callback. */
export class AgentBatch {
  private active?: AgentTaskScheduler;
  private aborted = false;
  private readonly pendingTools = new Set<Promise<void>>();
  private cleanupUnsafe = false;

  /** A child may return a cancellation receipt before its final tool finishes writing. */
  retainUntil(done: Promise<void>): void {
    this.pendingTools.add(done);
    void done.then(() => this.pendingTools.delete(done), () => {
      this.pendingTools.delete(done);
      this.preserveWorkspace();
    });
  }
  preserveWorkspace(): void {
    this.cleanupUnsafe = true;
  }

  /** A cancelled or draining batch cannot hand off a workspace or start a repair. */
  get readyForHandoff(): boolean {
    return !this.aborted && !this.active && !this.cleanupUnsafe && !this.pendingTools.size;
  }

  abort(): void {
    this.aborted = true;
    this.active?.abort("Orchestration was interrupted.");
  }
  async run<T>(maxConcurrency: number, tasks: AgentTask<T>[]): Promise<AgentTaskResult<T>[]> {
    if (this.active) throw Error("An agent batch is still running.");
    const scheduler = new AgentTaskScheduler({ maxConcurrency });
    this.active = scheduler;
    if (this.aborted) scheduler.abort();
    try {
      return await scheduler.run(tasks);
    } finally {
      if (scheduler.draining) {
        void scheduler.drain().then(() => {
          if (this.active === scheduler) this.active = undefined;
        });
      } else this.active = undefined;
    }
  }
  /** Cleanup runs synchronously on normal completion and after actual shutdown on timeout. */
  afterDrain(cleanup: () => void): void {
    if (this.cleanupUnsafe) return;
    if (!this.active?.draining && !this.pendingTools.size) {
      cleanup();
      return;
    }
    // A draining callback may add another tool while disposing its loop.
    const settle = async () => {
      await this.active?.drain();
      await Promise.all(this.pendingTools);
      if (!this.cleanupUnsafe) cleanup();
    };
    void settle().catch(() => this.preserveWorkspace());
  }
}
