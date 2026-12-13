import {
  compileTaskGraph,
  conflicts,
  type ScheduledTask,
  type AgentTask,
} from "./AgentTaskGraph.js";
export type { AgentTask, AgentTaskAccess } from "./AgentTaskGraph.js";

export type AgentTaskResult<T> =
  | { id: string; status: "completed"; value: T }
  | { id: string; status: "failed"; error: Error }
  | { id: string; status: "blocked"; error: Error }
  | { id: string; status: "aborted"; error: Error };

export interface AgentTaskSchedulerOptions {
  maxConcurrency?: number;
  /** Time allowed for a task to cooperate with cancellation after timeout. */
  abortGraceMs?: number;
}

/**
 * Runs a bounded task DAG with dependency, timeout, cancellation and workspace
 * ownership controls. Tasks that can mutate an overlapping scope never run in
 * parallel; independent read-only reviewers can fan out safely.
 */
export class AgentTaskScheduler {
  private readonly outstanding = new Set<Promise<unknown>>();
  private readonly controller = new AbortController();
  private readonly maxConcurrency: number;
  private readonly abortGraceMs: number;
  private state: "idle" | "running" | "finished" = "idle";

  public constructor(options: AgentTaskSchedulerOptions = {}) {
    if (
      !Number.isFinite(options.maxConcurrency ?? 2)
      || !Number.isFinite(options.abortGraceMs ?? 5000)
    )
      throw Error("Invalid agent scheduler limits.");
    this.maxConcurrency = Math.max(
      1,
      Math.min(16, Math.floor(options.maxConcurrency ?? 2)),
    );
    this.abortGraceMs = Math.max(
      100,
      Math.min(30_000, Math.floor(options.abortGraceMs ?? 5_000)),
    );
  }

  public abort(reason = "Agent task scheduling was aborted."): void {
    if (!this.controller.signal.aborted) {
      this.controller.abort(new Error(reason));
    }
  }

  public async run<T>(tasks: AgentTask<T>[]): Promise<AgentTaskResult<T>[]> {
    if (this.state !== "idle") {
      throw new Error("AgentTaskScheduler instances can only run once.");
    }
    const { plan, blocked } = compileTaskGraph(tasks);
    this.state = "running";
    try {
      if (blocked.length)
        return plan.map(({ id }) => ({
          id,
          status: "blocked",
          error: Error("Task dependency cycle or deadlock: " + blocked.join(", ")),
        }));
      return await this.runGraph(plan);
    } finally {
      this.state = "finished";
    }
  }

  /** A timeout can return before a non-cooperative runner releases its workspace. */
  public get draining(): boolean {
    return this.outstanding.size > 0;
  }

  /** Wait for real runner settlement before disposing resources it owns. */
  public async drain(): Promise<void> {
    await Promise.allSettled(this.outstanding);
  }

  private async runGraph<T>(
    tasks: ScheduledTask<T>[],
  ): Promise<AgentTaskResult<T>[]> {
    const pending = new Map(tasks.map((task) => [task.id, task]));
    const running = new Map<
      string,
      { task: ScheduledTask<T>; promise: Promise<AgentTaskResult<T>> }
    >();
    const results = new Map<string, AgentTaskResult<T>>();

    while (pending.size > 0 || running.size > 0) {
      if (this.controller.signal.aborted) {
        for (const task of pending.values()) {
          results.set(task.id, {
            id: task.id,
            status: "aborted",
            error: abortError(this.controller.signal),
          });
        }
        pending.clear();
      }

      this.blockFailedDependents(pending, results);

      for (const task of pending.values()) {
        if (running.size >= this.maxConcurrency) break;
        if (!dependenciesCompleted(task, results)) continue;
        if (
          [...running.values()].some(({ task: active }) => conflicts(task, active))
        ) {
          continue;
        }
        pending.delete(task.id);
        running.set(task.id, { task, promise: this.runTask(task) });
      }

      if (running.size === 0) break;
      const settled = await Promise.race(
        [...running.values()].map(({ promise }) => promise),
      );
      running.delete(settled.id);
      results.set(settled.id, settled);
    }

    return tasks.map((task) => {
      const result = results.get(task.id);
      if (!result) throw new Error(`Task result missing: ${task.id}`);
      return result;
    });
  }

  private blockFailedDependents<T>(
    pending: Map<string, ScheduledTask<T>>,
    results: Map<string, AgentTaskResult<T>>,
  ): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const task of pending.values()) {
        const failedDependency = (task.dependsOn ?? []).find((dependency) => {
          const result = results.get(dependency);
          return result && result.status !== "completed";
        });
        if (!failedDependency) continue;
        pending.delete(task.id);
        results.set(task.id, {
          id: task.id,
          status: "blocked",
          error: new Error(`Dependency did not complete: ${failedDependency}`),
        });
        changed = true;
      }
    }
  }

  private async runTask<T>(task: ScheduledTask<T>): Promise<AgentTaskResult<T>> {
    const taskController = new AbortController();
    const signal = AbortSignal.any([
      this.controller.signal,
      taskController.signal,
    ]);
    const timeoutMs = Math.max(
      1_000,
      Math.min(3_600_000, Math.floor(task.timeoutMs ?? 600_000)),
    );
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutResult = new Promise<AgentTaskResult<T>>((resolve) => {
      timeout = setTimeout(() => {
        const error = new Error(`Agent task timed out after ${timeoutMs}ms.`);
        taskController.abort(error);
        resolve({ id: task.id, status: "failed", error });
        this.abort(
          `Agent task ${task.id} timed out; the remaining task graph was cancelled.`,
        );
      }, timeoutMs);
    });
    let removeSchedulerAbortListener = (): void => undefined;
    const schedulerAbortResult = new Promise<AgentTaskResult<T>>((resolve) => {
      const onAbort = () => {
        if (taskController.signal.aborted) return;
        resolve({
          id: task.id,
          status: "aborted",
          error: abortError(this.controller.signal),
        });
      };
      removeSchedulerAbortListener = () =>
        this.controller.signal.removeEventListener("abort", onAbort);
      this.controller.signal.addEventListener("abort", onAbort, {
        once: true,
      });
      if (this.controller.signal.aborted) onAbort();
    });
    const runResult: Promise<AgentTaskResult<T>> = Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return task.run(signal);
      })
      .then<AgentTaskResult<T>>((value) => ({
        id: task.id,
        status: "completed",
        value,
      }))
      .catch((error: unknown): AgentTaskResult<T> => {
        return {
          id: task.id,
          status: signal.aborted ? "aborted" : "failed",
          error: toError(error),
        };
      });
    this.outstanding.add(runResult);
    void runResult.then(() => this.outstanding.delete(runResult));
    try {
      const result = await Promise.race([
        runResult,
        timeoutResult,
        schedulerAbortResult,
      ]);
      const cancellationNeedsGrace = (result.status === "failed" && taskController.signal.aborted)
        || (result.status === "aborted" && this.controller.signal.aborted);
      if (!cancellationNeedsGrace) {
        return result;
      }

      // Give cooperative tasks a bounded window to stop before returning the
      // graph result. No further tasks are launched after cancellation because
      // the scheduler-level signal is aborted for both user and timeout paths.
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          runResult.then(() => undefined),
          new Promise<void>((resolve) => {
            graceTimer = setTimeout(resolve, this.abortGraceMs);
            // The scheduler must finish its bounded cancellation handshake
            // before the caller receives a terminal graph result.
          }),
        ]);
      } finally {
        if (graceTimer) clearTimeout(graceTimer);
      }
      return result;
    } finally {
      if (timeout) clearTimeout(timeout);
      removeSchedulerAbortListener();
    }
  }
}

function dependenciesCompleted<T>(
  task: ScheduledTask<T>,
  results: Map<string, AgentTaskResult<T>>,
): boolean {
  return (task.dependsOn ?? []).every(
    (dependency) => results.get(dependency)?.status === "completed",
  );
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Agent task scheduling was aborted.");
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
