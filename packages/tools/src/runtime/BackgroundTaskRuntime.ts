import { randomUUID } from "node:crypto";
import {
  buildSanitizedChildEnvironment,
  spawnOwnedCommand,
  type WorkspaceCommandAdmission,
  redactSecrets,
  resolveSafePath,
} from "@cobun-oven/shared";
import { sandboxInvocation } from "@cobun-oven/sandbox";
import { resolveCommandShellInvocation } from "../shell/commandShell.js";
import {
  BackgroundTaskTerminationError,
  type BackgroundTaskService,
  type BackgroundTaskSnapshot,
  type BackgroundTaskStatus,
  type StartBackgroundCommandRequest,
  type BackgroundTaskRuntimeOptions,
  type BackgroundTaskQuery,
  type BackgroundTaskLifecycleEvent,
} from "./background/Contracts.js";
import { CommandAdmission, type BackgroundCommandScope } from "./background/CommandAdmission.js";
import { CommandProcess } from "./background/CommandProcess.js";
import { TaskOutput } from "./background/TaskOutput.js";
import {
  TaskHistory,
  type ManagedBackgroundTask,
  type TaskEntry,
} from "./background/TaskHistory.js";
export * from "./background/Contracts.js";
export { signalProcessTree } from "./ProcessTree.js";
const DEFAULT_MAX_CONCURRENT_TASKS = 8;
const DEFAULT_MAX_RETAINED_TASKS = 64;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_TERMINATE_GRACE_MS = 2_000;

const MAX_WAIT_MS = 30_000;

/**
 * Owns workspace command processes independently from the agent loop.
 *
 * The runtime keeps output bounded, scopes task access to a session, reaps
 * process trees on shutdown, and exposes lifecycle snapshots to tools and UIs.
 */
export class BackgroundTaskRuntime implements BackgroundTaskService {
  private readonly admission = new CommandAdmission(scope =>
    this.stopTasks(
      this.history.entries().filter(task => !("saved" in task) && task.owner === scope),
    )
  );
  private readonly history: TaskHistory;
  private readonly maxConcurrentTasks: number;

  private readonly maxOutputBytes: number;
  private readonly terminateGraceMs: number;
  private readonly workspaceFence?: WorkspaceCommandAdmission;
  private readonly workspaceRoot: string;
  private readonly journal?: BackgroundTaskRuntimeOptions["journal"];
  private readonly retainSession?: BackgroundTaskRuntimeOptions["retainSession"];
  private readonly onEvent?: BackgroundTaskRuntimeOptions["onEvent"];

  private readonly closingSessions = new Map<string, Promise<void>>();

  private disposed = false;
  private disposal?: Promise<void>;

  public constructor(options: BackgroundTaskRuntimeOptions) {
    this.workspaceFence = options.workspaceFence;
    this.workspaceRoot = options.workspaceRoot;
    this.maxConcurrentTasks = clampInteger(
      options.maxConcurrentTasks,
      1,
      32,
      DEFAULT_MAX_CONCURRENT_TASKS,
    );
    const maxRetainedTasks = clampInteger(
      options.maxRetainedTasks,
      this.maxConcurrentTasks,
      256,
      DEFAULT_MAX_RETAINED_TASKS,
    );
    this.maxOutputBytes = clampInteger(
      options.maxOutputBytes,
      16 * 1024,
      16 * 1024 * 1024,
      DEFAULT_MAX_OUTPUT_BYTES,
    );
    this.terminateGraceMs = clampInteger(
      options.terminateGraceMs,
      100,
      30_000,
      DEFAULT_TERMINATE_GRACE_MS,
    );
    this.onEvent = options.onEvent;
    this.retainSession = options.retainSession;
    this.journal = options.journal;
    this.history = new TaskHistory(this.journal, maxRetainedTasks);
  }

  /** Bind launches to their turn, while allowing completed turns to leave intentional services running. */
  public withRunScope<T>(
    sessionId: string,
    signal: AbortSignal | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    return this.admission.withRunScope(sessionId, signal, run);
  }
  public stopCurrentRun(): Promise<void> {
    return this.admission.stopCurrentRun();
  }

  public restoreSession(sessionId: string, delivered: ReadonlySet<string>): void {
    // A disposed loop may still need persisted receipts for inspection and rollback.
    if (this.closingSessions.has(sessionId))
      throw Error("This background task session is closing.");
    this.history.restoreSession(sessionId, delivered);
  }
  public acknowledgeDelivered(sessionId: string, markers: ReadonlySet<string>): void {
    this.history.acknowledgeDelivered(sessionId, markers);
  }
  public acknowledgeNotifications(
    sessionId: string,
    tasks: readonly Pick<BackgroundTaskSnapshot, "id" | "status">[],
  ): void {
    this.history.acknowledgeNotifications(sessionId, tasks);
  }
  private assertAcceptingCommands(sessionId: string): void {
    if (this.disposed) {
      throw new Error("Background task runtime is already disposed.");
    }
    if (this.closingSessions.has(sessionId)) {
      throw new Error("This background task session is closing.");
    }
  }

  public async startCommand(
    request: StartBackgroundCommandRequest,
  ): Promise<BackgroundTaskSnapshot> {
    this.assertAcceptingCommands(request.sessionId);
    return this.admission.dispatch(
      request,
      this.workspaceFence,
      (snapshot, owner, signal) => this.launch(snapshot, owner, signal),
    );
  }

  private launch(
    request: StartBackgroundCommandRequest,
    owner: BackgroundCommandScope | undefined,
    signal: AbortSignal,
  ): BackgroundTaskSnapshot {
    this.assertAcceptingCommands(request.sessionId);
    const activeCount = this.history.entries().filter(
      (task) => task.status === "running",
    ).length;
    if (activeCount >= this.maxConcurrentTasks) {
      throw new Error(
        `Background task limit reached (${this.maxConcurrentTasks}). Stop an active task before starting another.`,
      );
    }
    if (!request.command.trim() || request.command.length > 100_000) {
      throw new Error(
        "Background command must contain 1 to 100000 characters.",
      );
    }
    if (!request.sessionId.trim() || request.sessionId.length > 256) {
      throw new Error("Background task session id is invalid.");
    }
    const stdinPayload = request.stdin;
    if (stdinPayload !== undefined && Buffer.byteLength(stdinPayload, "utf8") > 65_536) {
      throw new Error("Background command stdin exceeds 64 KiB.");
    }
    const safeCwd = resolveSafePath(this.workspaceRoot, request.cwd);
    const notify = request.notifyOnCompletion !== false;
    this.history.prepareLaunch(request.sessionId, notify, activeCount);
    const id = `bg_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const startedAt = Date.now();
    const release = this.retainSession?.(request.sessionId);
    const intent: BackgroundTaskSnapshot = {
      id,
      sessionId: request.sessionId,
      command: redactSecrets(request.command),
      cwd: safeCwd,
      status: "running",
      startedAt: new Date(startedAt).toISOString(),
      durationMs: 0,
      exitCode: null,
      stdout: "",
      stderr: "",
      outputBytes: 0,
      droppedOutputBytes: 0,
      outputTruncated: false,
    };
    let recorded = false;
    let commandProcess: ReturnType<typeof spawnOwnedCommand>;
    try {
      const invocation = request.invocation ?? resolveCommandShellInvocation(request.command);
      const sandboxed = sandboxInvocation(invocation, {
        cwd: safeCwd,
        mode: request.sandbox?.mode ?? "auto",
        network: request.sandbox?.network ?? "inherit",
        environment: request.environment,
        trustRoots: request.sandbox?.trustRoots,
      });
      this.journal?.(request.sessionId).record({ ...intent }, notify);
      recorded = true;
      signal.throwIfAborted();
      this.assertAcceptingCommands(request.sessionId);
      commandProcess = spawnOwnedCommand(sandboxed.file, sandboxed.args, {
        workspaceFence: this.workspaceFence,
        terminateGraceMs: this.terminateGraceMs,
        cwd: safeCwd,
        env: request.environment
          ? { ...request.environment }
          : buildSanitizedChildEnvironment(),
      });
      commandProcess.child.stdin.on("error", () => {});
      commandProcess.child.stdin.end(stdinPayload, "utf8");
    } catch (error: unknown) {
      if (recorded) {
        const failure: BackgroundTaskSnapshot = {
          ...intent,
          status: "failed",
          endedAt: new Date().toISOString(),
          stderr: errorMessage(error),
        };
        this.history.recordFailure(failure, notify, release);
      } else release?.();
      throw new Error(
        `Unable to start background command: ${errorMessage(error)}`,
      );
    }

    const task: ManagedBackgroundTask = {
      owner,
      notifyOnCompletion: notify,
      id,
      sequence: 0,
      sessionId: request.sessionId,
      command: redactSecrets(request.command),
      cwd: safeCwd,
      status: "running",
      startedAt,
      exitCode: null,

      output: new TaskOutput(this.maxOutputBytes),
      release,
      waiters: new Set(),
    };
    this.history.register(task);

    task.process = CommandProcess.observe(
      id,
      commandProcess,
      this.terminateGraceMs,
      request.timeoutMs,
      task.output,
      (status, code, signal) => this.settleTask(task, status, code, signal),
    );

    const snapshot = this.history.snapshot(task);
    this.emitLifecycle({ type: "started", task: { ...snapshot } });
    return snapshot;
  }

  public async getTasks(
    sessionId: string,
    query: BackgroundTaskQuery = {},
    abortSignal?: AbortSignal,
  ): Promise<BackgroundTaskSnapshot[]> {
    const selected = this.history.selectTasks(sessionId, query.taskIds);
    await this.waitForSelection(selected, query, abortSignal);
    return selected.map((task) => this.history.snapshot(task));
  }

  /** Wait without materializing process output for a status-only observer. */
  public waitForTaskChange(
    sessionId: string,
    taskIds: string[],
    waitMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.waitForSelection(
      this.history.selectTasks(sessionId, taskIds),
      { waitMs, waitFor: "any" },
      signal,
    );
  }

  private async waitForSelection(
    selected: TaskEntry[],
    query: BackgroundTaskQuery,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const waitMs = clampInteger(query.waitMs, 0, MAX_WAIT_MS, 0);
    const active = selected.filter((task): task is ManagedBackgroundTask =>
      task.status === "running"
    );
    const alreadyReady = query.waitFor === "any" && active.length < selected.length;
    if (waitMs > 0 && active.length && !alreadyReady && !abortSignal?.aborted) {
      // Polls on a long-lived server must detach on timeout and cancellation.
      // Repeated Promise.race calls on a single completion retain every losing waiter.
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timer);
          for (const task of active) task.waiters.delete(onCompletion);
          abortSignal?.removeEventListener("abort", finish);
          resolve();
        };
        const onCompletion = () => {
          if (query.waitFor === "any" || active.every(task => task.status !== "running")) finish();
        };
        const timer = setTimeout(finish, waitMs);
        for (const task of active) task.waiters.add(onCompletion);
        abortSignal?.addEventListener("abort", finish, { once: true });
      });
    }
  }

  public listTasks(sessionId: string) {
    return this.history.listTasks(sessionId);
  }
  public listTaskSummaries(sessionId: string) {
    return this.history.listTaskSummaries(sessionId);
  }
  public listWorkspaceTaskSummaries() {
    return this.history.listWorkspaceTaskSummaries();
  }

  public async killTask(
    sessionId: string,
    taskId: string,
  ): Promise<BackgroundTaskSnapshot> {
    const task = this.history.requireTask(sessionId, taskId);
    if (task.status === "outcome_unknown")
      throw Error(
        "The previous runtime stopped before reporting an exit result. No live handle is available to stop this task.",
      );
    if (task.status === "running") {
      await this.terminateTask(task, "killed");
    }
    return this.history.snapshot(task);
  }

  public pendingNotifications(sessionId: string) {
    return this.history.pendingNotifications(sessionId);
  }
  public drainNotifications(sessionId: string) {
    return this.history.drainNotifications(sessionId);
  }

  /** Close this session's tasks and discard its retained output after termination. */
  public cancelSession(sessionId: string): Promise<void> {
    this.admission.cancel(sessionId);
    const closing = this.closingSessions.get(sessionId);
    if (closing) return closing;
    const tasks = this.history.entries().filter(task => task.sessionId === sessionId);
    this.history.clearNotices(sessionId);
    for (const task of tasks) {
      if (!("saved" in task)) task.notifyOnCompletion = false;
    }
    const cleanup = this.stopTasks(tasks).then(() => {
      this.history.flush(sessionId);
      this.history.forget(tasks);
    }).finally(() => {
      this.closingSessions.delete(sessionId);
    });
    this.closingSessions.set(sessionId, cleanup);
    return cleanup;
  }

  public dispose(): Promise<void> {
    this.disposed = true;
    this.admission.cancel();
    this.disposal ??= this.stopTasks(this.history.entries()).then(() => this.history.flush())
      .finally(() => {
        this.disposal = undefined;
      });
    return this.disposal;
  }

  private async stopTasks(tasks: TaskEntry[]): Promise<void> {
    const results = await Promise.allSettled(
      tasks
        .filter((task): task is ManagedBackgroundTask => task.status === "running")
        .map((task) => this.terminateTask(task, "killed")),
    );
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [errorMessage(result.reason)] : []
    );
    if (failures.length > 0) throw new BackgroundTaskTerminationError(failures.join("\n"));
  }

  private settleTask(
    task: ManagedBackgroundTask,
    status: Exclude<BackgroundTaskStatus, "running">,
    exitCode: number | null,
    signal?: string,
  ): void {
    if (task.status !== "running") return;
    task.exitCode = exitCode;
    task.signal = signal;
    task.endedAt = Date.now();
    task.process = undefined;
    task.owner = undefined;
    task.status = status;
    const snapshot = this.history.snapshot(task);
    this.history.recordTerminal(task, snapshot);
    for (const notify of task.waiters) notify();
    task.waiters.clear();
    this.emitLifecycle({ type: "completed", task: snapshot });
  }

  private terminateTask(
    task: ManagedBackgroundTask,
    status: "killed" | "timed_out",
  ): Promise<void> {
    return task.process?.stop(status) ?? Promise.resolve();
  }

  private emitLifecycle(event: BackgroundTaskLifecycleEvent): void {
    try {
      this.onEvent?.(event);
    } catch {
      // Observability must never change process lifecycle behavior.
    }
  }
}

function clampInteger(
  value: number | undefined,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(value)));
}

function errorMessage(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error))
    .replace(/[\r\n]+/g, " ")
    .slice(0, 2_000);
}
