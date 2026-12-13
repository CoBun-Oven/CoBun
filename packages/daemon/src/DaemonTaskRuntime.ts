import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  DaemonClaimConflict,
  DaemonOwnershipEnded,
  DaemonStorageBusy,
  DaemonTaskNotFound,
} from "./DaemonRequestError.js";
import { DaemonQueueScheduler } from "./DaemonQueueScheduler.js";
import type { DaemonExecutionTicket } from "./DaemonExecutionGuard.js";
import {
  MAX_DAEMON_TASKS,
  type DaemonEvent,
  type DaemonLeaseId,
  type DaemonTaskId,
  type DaemonTaskRecord,
} from "./DaemonProtocol.js";
import type { DaemonStore } from "./DaemonStore.js";

const HEARTBEAT_INTERVAL_MS = 10_000;
const TERMINAL_WRITE_BUDGET_MS = 5_000;

export interface DaemonTaskRunner {
  run(
    task: DaemonTaskRecord,
    emit: (type: string, payload?: Record<string, unknown>, startedSessionId?: string) => void,
    signal: AbortSignal,
    ticket?: DaemonExecutionTicket,
  ): Promise<{
    state: "completed" | "failed" | "aborted";
    exitCode?: number;
    error?: string;
    sessionId?: string;
  }>;
}

const RunnerResultSchema = z.object({
  state: z.enum(["completed", "failed", "aborted"]),
  exitCode: z.number().int().min(0).max(255).optional(),
  error: z.string().optional(),
  sessionId: z.string().min(1).max(200).optional(),
});

type PendingTerminal = Awaited<ReturnType<DaemonTaskRunner["run"]>> & {
  eventWriteFailed?: boolean;
};

interface ActiveAttempt {
  attempt: number;
  controller: AbortController;
  lease: DaemonLeaseId;
  heartbeat: NodeJS.Timeout;
  completion: Promise<void>;
  terminal?: PendingTerminal;
  finalizationStopped?: boolean;
}

interface DaemonTaskRuntimeOptions {
  store: Pick<
    DaemonStore,
    | "queueRevision"
    | "listTasks"
    | "getTask"
    | "ownsTask"
    | "claimExecution"
    | "heartbeat"
    | "finishTask"
    | "cancelTask"
    | "appendEvent"
  >;
  runner: DaemonTaskRunner;
  maxConcurrentTasks?: number;
  canRun(task: DaemonTaskRecord): boolean;
  onTerminal(id: DaemonTaskId, event?: DaemonEvent): void;
  onEvent(event: DaemonEvent): void;
}

/** Own task admission to runners, execution lifetime, and terminal publication. */
export class DaemonTaskRuntime {
  private readonly attempts = new Map<DaemonTaskId, ActiveAttempt>();
  private readonly maxConcurrentTasks: number;
  private readonly metrics = {
    guardWaits: 0,
    runnerStarts: 0,
    eventWriteFailures: 0,
    terminalRetries: 0,
    terminalFailures: 0,
    observerFailures: 0,
  };
  private readonly scheduler: DaemonQueueScheduler;

  constructor(private readonly options: DaemonTaskRuntimeOptions) {
    const concurrency = options.maxConcurrentTasks ?? 4;
    this.maxConcurrentTasks = Number.isSafeInteger(concurrency)
      ? Math.max(1, Math.min(concurrency, 32))
      : 4;
    this.scheduler = new DaemonQueueScheduler(
      () => options.store.queueRevision(),
      () => this.dispatchReadyTasks(),
    );
  }

  public diagnostics() {
    return {
      concurrency: this.maxConcurrentTasks,
      ...this.scheduler.diagnostics(),
      ...this.metrics,
    };
  }

  // Subscribers run after commit. Their failures must never change a durable outcome.
  private notify(observer: () => void): void {
    try {
      observer();
    } catch {
      this.metrics.observerFailures++;
    }
  }

  public get activeCount(): number {
    return this.attempts.size;
  }

  public start(): void {
    this.scheduler.start();
  }

  public wake(): void {
    this.scheduler.wake();
  }

  /** Recheck local lease ownership and wake for work submitted by a peer. */
  public observe(id?: DaemonTaskId): void {
    for (const [taskId, attempt] of this.attempts) {
      if ((id && taskId !== id) || attempt.controller.signal.aborted) continue;
      try {
        if (!this.options.store.ownsTask(taskId, attempt.lease))
          attempt.controller.abort(new Error("Task ownership ended."));
      } catch { /* A transient read failure is also checked by the heartbeat. */ }
    }
    if (id && this.attempts.has(id)) return;
    try {
      if (!id || this.options.store.getTask(id)?.state === "queued") this.scheduler.wake();
    } catch {
      this.scheduler.wake();
    }
  }

  /** Stop dispatch and let cooperative runners release their resources. */
  public async beginShutdown(): Promise<void> {
    this.scheduler.stop();
    const completions = Array.from(this.attempts.values(), attempt => attempt.completion);
    for (const attempt of this.attempts.values())
      if (!attempt.terminal) attempt.controller.abort(new Error("Daemon is shutting down."));
    await Promise.allSettled(completions);
  }

  /** Publish any remaining outcomes after the host's shutdown grace period. */
  public finishShutdown(): void {
    for (const [taskId, attempt] of this.attempts) {
      attempt.finalizationStopped = true;
      clearInterval(attempt.heartbeat);
      try {
        this.commitAttempt(
          taskId,
          attempt,
          attempt.terminal ?? {
            state: "aborted",
            error: "Daemon stopped while the task was running.",
          },
        );
      } catch (error) {
        if (!(error instanceof DaemonOwnershipEnded || error instanceof DaemonTaskNotFound))
          this.metrics.terminalFailures++;
      }
    }
  }

  private dispatchReadyTasks(): boolean {
    if (this.attempts.size >= this.maxConcurrentTasks) return false;
    const queued = this.options.store.listTasks(MAX_DAEMON_TASKS, "queued")
      .filter(task => task.state === "queued" && !this.attempts.has(task.id))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    let waiting = false;
    let failure: unknown;
    for (const task of queued) {
      if (this.attempts.size >= this.maxConcurrentTasks) break;
      if (!this.options.canRun(task)) continue;
      try {
        if (!this.startTask(task.id)) waiting = true;
      } catch (error) {
        if (error instanceof DaemonStorageBusy) throw error;
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
    return waiting;
  }

  private startTask(taskId: DaemonTaskId): boolean {
    let execution;
    try {
      execution = this.options.store.claimExecution(
        taskId,
        process.pid,
        { canClaim: task => this.options.canRun(task), lockTimeoutMs: 0 },
      );
    } catch (error: unknown) {
      if (error instanceof DaemonClaimConflict || error instanceof DaemonTaskNotFound)
        return true;
      throw error;
    }
    if (!execution) {
      this.metrics.guardWaits++;
      return false;
    }
    const { task, ticket, release, ownerLeaseId } = execution;
    let expiresAt = Date.parse(task.owner!.leaseExpiresAt);
    const controller = new AbortController();
    const heartbeat = setInterval(() => {
      try {
        const current = this.options.store.heartbeat(taskId, ownerLeaseId, 0);
        if (current.owner?.leaseId !== ownerLeaseId)
          controller.abort(new Error("Task ownership ended."));
        else expiresAt = Date.parse(current.owner.leaseExpiresAt);
      } catch (error: unknown) {
        if (Date.now() >= expiresAt || (error instanceof Error && /not found/i.test(error.message)))
          controller.abort(error);
      }
    }, HEARTBEAT_INTERVAL_MS);
    heartbeat.unref();
    const completion = Promise.resolve().then(() =>
      this.runAttempt(task, ownerLeaseId, controller, ticket)
    )
      .finally(() => {
        clearInterval(heartbeat);
        this.attempts.delete(taskId);
        try {
          release();
        } finally {
          this.scheduler.wake();
        }
      }).catch(() => undefined);
    this.attempts.set(taskId, {
      attempt: task.attempt,
      controller,
      lease: ownerLeaseId,
      heartbeat,
      completion,
    });
    return true;
  }

  private async runAttempt(
    task: DaemonTaskRecord,
    lease: DaemonLeaseId,
    controller: AbortController,
    ticket: DaemonExecutionTicket,
  ): Promise<void> {
    let result: Awaited<ReturnType<DaemonTaskRunner["run"]>>;
    let emitting = true;
    let publicationError: string | undefined;
    try {
      controller.signal.throwIfAborted();
      if (!this.options.store.ownsTask(task.id, lease)) return;
      this.metrics.runnerStarts++;
      result = RunnerResultSchema.parse(
        await this.options.runner.run(
          structuredClone(task),
          (type, payload, sessionId) => {
            if (!emitting || controller.signal.aborted) return;
            try {
              this.emitEvent(task.id, type, payload, lease, sessionId);
            } catch (error) {
              this.metrics.eventWriteFailures++;
              publicationError = "Could not save the daemon task event: "
                + (error instanceof Error ? error.message : String(error));
              controller.abort(new Error("Task event storage failed."));
            }
          },
          controller.signal,
          ticket,
        ),
      );
    } catch (error: unknown) {
      result = { state: "failed", error: error instanceof Error ? error.message : String(error) };
    } finally {
      emitting = false;
    }
    if (publicationError) result = { state: "failed", error: publicationError };
    const attempt = this.attempts.get(task.id);
    if (attempt?.lease !== lease || attempt.finalizationStopped) return;
    // Freeze the outcome before retrying storage so shutdown can preserve a completed result.
    const terminal: PendingTerminal = {
      ...result,
      state: controller.signal.aborted && !publicationError ? "aborted" : result.state,
      eventWriteFailed: Boolean(publicationError),
    };
    attempt.terminal = terminal;
    const deadline = performance.now() + TERMINAL_WRITE_BUDGET_MS;
    let backoff = 50;
    while (!attempt.finalizationStopped) {
      try {
        this.commitAttempt(task.id, attempt, terminal);
        return;
      } catch (error) {
        if (error instanceof DaemonOwnershipEnded || error instanceof DaemonTaskNotFound) return;
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          this.metrics.terminalFailures++;
          return;
        }
        this.metrics.terminalRetries++;
        await delay(Math.min(backoff, remaining), undefined, { ref: false });
        backoff = Math.min(backoff * 2, 500);
      }
    }
  }

  private commitAttempt(
    taskId: DaemonTaskId,
    attempt: ActiveAttempt,
    terminal: PendingTerminal,
  ): void {
    this.options.store.finishTask(
      taskId,
      terminal.state,
      { ...terminal, ownerLeaseId: attempt.lease, lockTimeoutMs: 0 },
      event => this.notify(() => this.options.onTerminal(taskId, event)),
    );
  }

  /** Cancel the observed attempt and notify its local runner. */
  public cancel(taskId: DaemonTaskId, expectedAttempt: number): DaemonTaskRecord {
    const canceled = this.options.store.cancelTask(
      taskId,
      event => this.notify(() => this.options.onTerminal(taskId, event)),
      expectedAttempt,
    );
    const running = this.attempts.get(taskId);
    if (running?.attempt === canceled.attempt && canceled.state === "canceled") {
      running.controller.abort(new Error("Canceled by client."));
    }
    return canceled;
  }

  private emitEvent(
    taskId: DaemonTaskId,
    type: string,
    payload: Record<string, unknown> = {},
    ownerLeaseId?: DaemonLeaseId,
    startedSessionId?: string,
  ): void {
    const event = this.options.store.appendEvent(
      taskId,
      type,
      payload,
      ownerLeaseId,
      startedSessionId,
    );
    if (event) this.notify(() => this.options.onEvent(event));
  }
}
