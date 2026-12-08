import { execFile, spawn, type ChildProcess } from "child_process";
import { randomUUID } from "crypto";
import {
  buildSanitizedChildEnvironment,
  HIDDEN_CHILD_PROCESS_OPTIONS,
  redactSecrets,
  resolveSafePath,
} from "@cobun-oven/shared";
import { resolveCommandShellInvocation } from "../shell/commandShell.js";
import {
  sandboxInvocation,
  type ProcessSandboxMode,
  type ProcessSandboxNetwork,
} from "@cobun-oven/sandbox";

export type BackgroundTaskStatus = "running" | "completed" | "failed" | "killed" | "timed_out";

export interface BackgroundTaskSnapshot {
  id: string;
  sessionId: string;
  command: string;
  cwd: string;
  status: BackgroundTaskStatus;
  startedAt: string;
  endedAt?: string;
  durationMs: number;
  exitCode: number | null;
  signal?: string;
  stdout: string;
  stderr: string;
  outputBytes: number;
  droppedOutputBytes: number;
  outputTruncated: boolean;
}

export type BackgroundTaskSummary = Omit<
  BackgroundTaskSnapshot,
  "command" | "cwd" | "stdout" | "stderr"
>;

export interface StartBackgroundCommandRequest {
  command: string;
  /** Host-resolved argv; never populated from model-supplied tool input. */
  invocation?: { file: string; args: string[] };
  /** Foreground callers already consume completion; lifecycle events remain enabled. */
  notifyOnCompletion?: boolean;
  /** Optional bounded UTF-8 text delivered on standard input (used by hooks). */
  stdin?: string;
  cwd: string;
  sessionId: string;
  timeoutMs?: number;
  /** Precomputed permission-aware environment; never retained in snapshots. */
  environment?: NodeJS.ProcessEnv;
  sandbox?: {
    mode: ProcessSandboxMode;
    network: ProcessSandboxNetwork;
    trustRoots?: Record<string, string>;
  };
}

export interface BackgroundTaskQuery {
  taskIds?: string[];
  waitMs?: number;
  waitFor?: "any" | "all";
}

export type BackgroundTaskLifecycleEvent =
  | { type: "started"; task: BackgroundTaskSnapshot }
  | { type: "completed"; task: BackgroundTaskSnapshot };

export interface BackgroundTaskRuntimeOptions {
  workspaceRoot: string;
  maxConcurrentTasks?: number;
  maxRetainedTasks?: number;
  maxOutputBytes?: number;
  terminateGraceMs?: number;
  onEvent?(event: BackgroundTaskLifecycleEvent): void;
}

export interface BackgroundTaskService {
  startCommand(
    request: StartBackgroundCommandRequest,
  ): Promise<BackgroundTaskSnapshot>;
  getTasks(
    sessionId: string,
    query?: BackgroundTaskQuery,
    abortSignal?: AbortSignal,
  ): Promise<BackgroundTaskSnapshot[]>;
  listTasks(sessionId: string): BackgroundTaskSnapshot[];
  listTaskSummaries(sessionId: string): BackgroundTaskSummary[];
  listWorkspaceTaskSummaries(): BackgroundTaskSummary[];
  killTask(sessionId: string, taskId: string): Promise<BackgroundTaskSnapshot>;
  drainNotifications(sessionId: string): BackgroundTaskSnapshot[];
  cancelSession(sessionId: string): void;
  dispose(): Promise<void>;
}

interface OutputChunk {
  stream: "stdout" | "stderr";
  data: Buffer;
}

interface ManagedBackgroundTask {
  notifyOnCompletion: boolean;
  id: string;
  sequence: number;
  sessionId: string;
  command: string;
  cwd: string;
  status: BackgroundTaskStatus;
  startedAt: number;
  endedAt?: number;
  exitCode: number | null;
  signal?: string;
  child: ChildProcess;
  chunks: OutputChunk[];
  outputBytes: number;
  droppedOutputBytes: number;
  requestedStop?: "killed" | "timed_out";
  stopping?: Promise<void>;
  timeout?: ReturnType<typeof setTimeout>;
  completion: Promise<void>;
  resolveCompletion(): void;
}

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
  private readonly tasks = new Map<string, ManagedBackgroundTask>();
  private readonly notifications = new Map<string, BackgroundTaskSnapshot[]>();
  private readonly maxConcurrentTasks: number;
  private readonly maxRetainedTasks: number;
  private readonly maxOutputBytes: number;
  private readonly terminateGraceMs: number;
  private readonly workspaceRoot: string;
  private readonly onEvent?: BackgroundTaskRuntimeOptions["onEvent"];
  private nextTaskSequence = 0;
  private disposed = false;
  private disposal?: Promise<void>;

  public constructor(options: BackgroundTaskRuntimeOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.maxConcurrentTasks = clampInteger(
      options.maxConcurrentTasks,
      1,
      32,
      DEFAULT_MAX_CONCURRENT_TASKS,
    );
    this.maxRetainedTasks = clampInteger(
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
  }

  public async startCommand(
    request: StartBackgroundCommandRequest,
  ): Promise<BackgroundTaskSnapshot> {
    if (this.disposed) {
      throw new Error("Background task runtime is already disposed.");
    }
    const activeCount = [...this.tasks.values()].filter(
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
    this.pruneRetainedTasks();

    const id = `bg_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const startedAt = Date.now();
    let child: ChildProcess;
    try {
      const invocation = request.invocation ?? resolveCommandShellInvocation(request.command);
      const sandboxed = sandboxInvocation(invocation, {
        cwd: safeCwd,
        mode: request.sandbox?.mode ?? "auto",
        network: request.sandbox?.network ?? "inherit",
        environment: request.environment,
        trustRoots: request.sandbox?.trustRoots,
      });
      child = spawn(sandboxed.file, sandboxed.args, {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        cwd: safeCwd,
        env: request.environment
          ? { ...request.environment }
          : buildSanitizedChildEnvironment(),
        detached: process.platform !== "win32",
        stdio: stdinPayload !== undefined ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
      });
      if (stdinPayload !== undefined) {
        child.stdin?.on("error", () => {});
        child.stdin?.end(stdinPayload, "utf8");
      }
    } catch (error: unknown) {
      throw new Error(
        `Unable to start background command: ${errorMessage(error)}`,
      );
    }

    let resolveCompletion = (): void => undefined;
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    const task: ManagedBackgroundTask = {
      notifyOnCompletion: request.notifyOnCompletion !== false,
      id,
      sequence: ++this.nextTaskSequence,
      sessionId: request.sessionId,
      command: request.command,
      cwd: safeCwd,
      status: "running",
      startedAt,
      exitCode: null,
      child,
      chunks: [],
      outputBytes: 0,
      droppedOutputBytes: 0,
      completion,
      resolveCompletion,
    };
    this.tasks.set(id, task);

    child.stdout?.on("data", (data: Buffer | string) => {
      this.appendOutput(task, "stdout", data);
    });
    child.stderr?.on("data", (data: Buffer | string) => {
      this.appendOutput(task, "stderr", data);
    });
    child.once("error", (error) => {
      this.appendOutput(task, "stderr", `${errorMessage(error)}\n`);
      this.settleTask(task, "failed", null);
    });
    child.once("close", (exitCode, signal) => {
      const status = task.requestedStop ?? (exitCode === 0 ? "completed" : "failed");
      this.settleTask(task, status, exitCode, signal || undefined);
    });

    const timeoutMs = normalizeOptionalTimeout(request.timeoutMs);
    if (timeoutMs !== undefined) {
      task.timeout = setTimeout(() => {
        void this.terminateTask(task, "timed_out").catch((error: unknown) => {
          this.appendOutput(
            task,
            "stderr",
            `\nCoBun could not confirm timeout termination: ${errorMessage(error)}\n`,
          );
        });
      }, timeoutMs);
      task.timeout.unref?.();
    }

    const snapshot = this.snapshot(task);
    this.emitLifecycle({ type: "started", task: snapshot });
    return snapshot;
  }

  public async getTasks(
    sessionId: string,
    query: BackgroundTaskQuery = {},
    abortSignal?: AbortSignal,
  ): Promise<BackgroundTaskSnapshot[]> {
    const selected = this.selectTasks(sessionId, query.taskIds);
    const waitMs = clampInteger(query.waitMs, 0, MAX_WAIT_MS, 0);
    if (waitMs > 0 && selected.some((task) => task.status === "running")) {
      const active = selected.filter((task) => task.status === "running");
      const waitPromise = query.waitFor === "any"
        ? Promise.race(active.map((task) => task.completion))
        : Promise.all(active.map((task) => task.completion)).then(
          () => undefined,
        );
      await waitWithTimeout(waitPromise, waitMs, abortSignal);
    }
    return selected.map((task) => this.snapshot(task));
  }

  public listTasks(sessionId: string): BackgroundTaskSnapshot[] {
    return [...this.tasks.values()]
      .filter((task) => task.sessionId === sessionId)
      .sort(compareNewestTask)
      .map((task) => this.snapshot(task));
  }

  /** List task metadata without materializing retained process output. */
  public listTaskSummaries(sessionId: string): BackgroundTaskSummary[] {
    return [...this.tasks.values()]
      .filter((task) => task.sessionId === sessionId)
      .sort(compareNewestTask)
      .map((task) => this.summary(task));
  }

  /** Return metadata-only task state across sessions in this workspace runtime. */
  public listWorkspaceTaskSummaries(): BackgroundTaskSummary[] {
    return [...this.tasks.values()]
      .sort(compareNewestTask)
      .map((task) => this.summary(task));
  }

  public async killTask(
    sessionId: string,
    taskId: string,
  ): Promise<BackgroundTaskSnapshot> {
    const task = this.requireTask(sessionId, taskId);
    if (task.status === "running") {
      await this.terminateTask(task, "killed");
    }
    return this.snapshot(task);
  }

  public drainNotifications(sessionId: string): BackgroundTaskSnapshot[] {
    const notifications = this.notifications.get(sessionId) ?? [];
    this.notifications.delete(sessionId);
    return notifications;
  }

  public cancelSession(sessionId: string): void {
    this.notifications.delete(sessionId);
    for (const task of this.tasks.values()) {
      if (task.sessionId === sessionId && task.status === "running") {
        void this.terminateTask(task, "killed").catch(() => {
          // Session switching must remain synchronous; dispose retries later.
        });
      }
    }
  }

  public dispose(): Promise<void> {
    this.disposed = true;
    this.disposal ??= this.disposeActiveTasks().finally(() => {
      this.disposal = undefined;
    });
    return this.disposal;
  }

  private async disposeActiveTasks(): Promise<void> {
    const results = await Promise.allSettled(
      [...this.tasks.values()]
        .filter((task) => task.status === "running")
        .map((task) => this.terminateTask(task, "killed")),
    );
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [errorMessage(result.reason)] : []
    );
    if (failures.length > 0) throw new Error(failures.join("\n"));
  }

  private selectTasks(
    sessionId: string,
    taskIds?: string[],
  ): ManagedBackgroundTask[] {
    if (!taskIds || taskIds.length === 0) {
      return [...this.tasks.values()]
        .filter((task) => task.sessionId === sessionId)
        .sort(compareNewestTask);
    }
    return taskIds.map((taskId) => this.requireTask(sessionId, taskId));
  }

  private requireTask(
    sessionId: string,
    taskId: string,
  ): ManagedBackgroundTask {
    const task = this.tasks.get(taskId);
    if (!task || task.sessionId !== sessionId) {
      throw new Error(`Background task not found in this session: ${taskId}`);
    }
    return task;
  }

  private appendOutput(
    task: ManagedBackgroundTask,
    stream: OutputChunk["stream"],
    value: Buffer | string,
  ): void {
    if (task.status !== "running") return;
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
    if (data.length === 0) return;
    task.chunks.push({ stream, data });
    task.outputBytes += data.length;

    while (task.outputBytes > this.maxOutputBytes && task.chunks.length > 0) {
      const excess = task.outputBytes - this.maxOutputBytes;
      const first = task.chunks[0];
      if (first.data.length <= excess) {
        task.chunks.shift();
        task.outputBytes -= first.data.length;
        task.droppedOutputBytes += first.data.length;
      } else {
        first.data = first.data.subarray(excess);
        task.outputBytes -= excess;
        task.droppedOutputBytes += excess;
      }
    }
  }

  private snapshot(task: ManagedBackgroundTask): BackgroundTaskSnapshot {
    const stdout = Buffer.concat(
      task.chunks
        .filter((chunk) => chunk.stream === "stdout")
        .map((chunk) => chunk.data),
    ).toString("utf8");
    const stderr = Buffer.concat(
      task.chunks
        .filter((chunk) => chunk.stream === "stderr")
        .map((chunk) => chunk.data),
    ).toString("utf8");
    const endedAt = task.endedAt;
    return {
      id: task.id,
      sessionId: task.sessionId,
      command: redactSecrets(task.command),
      cwd: task.cwd,
      status: task.status,
      startedAt: new Date(task.startedAt).toISOString(),
      ...(endedAt ? { endedAt: new Date(endedAt).toISOString() } : {}),
      durationMs: Math.max(0, (endedAt ?? Date.now()) - task.startedAt),
      exitCode: task.exitCode,
      ...(task.signal ? { signal: task.signal } : {}),
      stdout: redactSecrets(stdout),
      stderr: redactSecrets(stderr),
      outputBytes: task.outputBytes,
      droppedOutputBytes: task.droppedOutputBytes,
      outputTruncated: task.droppedOutputBytes > 0,
    };
  }

  private summary(task: ManagedBackgroundTask): BackgroundTaskSummary {
    const endedAt = task.endedAt;
    return {
      id: task.id,
      sessionId: task.sessionId,
      status: task.status,
      startedAt: new Date(task.startedAt).toISOString(),
      ...(endedAt === undefined
        ? {}
        : { endedAt: new Date(endedAt).toISOString() }),
      durationMs: Math.max(0, (endedAt ?? Date.now()) - task.startedAt),
      exitCode: task.exitCode,
      ...(task.signal ? { signal: task.signal } : {}),
      outputBytes: task.outputBytes,
      droppedOutputBytes: task.droppedOutputBytes,
      outputTruncated: task.droppedOutputBytes > 0,
    };
  }

  private settleTask(
    task: ManagedBackgroundTask,
    status: Exclude<BackgroundTaskStatus, "running">,
    exitCode: number | null,
    signal?: string,
  ): void {
    if (task.status !== "running") return;
    task.status = status;
    task.exitCode = exitCode;
    task.signal = signal;
    task.endedAt = Date.now();
    if (task.timeout) clearTimeout(task.timeout);
    task.resolveCompletion();
    const snapshot = this.snapshot(task);
    if (task.notifyOnCompletion) {
      const pending = this.notifications.get(task.sessionId) ?? [];
      pending.push(snapshot);
      this.notifications.set(task.sessionId, pending.slice(-64));
    }
    this.emitLifecycle({ type: "completed", task: snapshot });
  }

  private terminateTask(
    task: ManagedBackgroundTask,
    status: "killed" | "timed_out",
  ): Promise<void> {
    if (task.status !== "running") return Promise.resolve();
    if (task.stopping) return task.stopping;
    task.requestedStop ??= status;
    if (task.timeout) clearTimeout(task.timeout);
    task.stopping = this.stopProcessTree(task, task.requestedStop).finally(() => {
      task.stopping = undefined;
    });
    return task.stopping;
  }

  private async stopProcessTree(
    task: ManagedBackgroundTask,
    status: "killed" | "timed_out",
  ): Promise<void> {
    const gracefulSignalConfirmed = await signalProcessTree(task.child, false);
    if (
      process.platform === "win32"
      && gracefulSignalConfirmed
      && task.status === "running"
    ) {
      // taskkill acknowledges the tree termination before Node necessarily
      // closes its stdio handles. Wait briefly for the close event so Windows
      // workspaces can be removed immediately after a task is killed.
      await waitForChildClosed(task.child, this.terminateGraceMs);
      if (task.status === "running") {
        releaseChildStreams(task.child);
        this.settleTask(task, status, task.child.exitCode);
      }
      return;
    }
    if (await waitWithTimeout(task.completion, this.terminateGraceMs)) return;
    const forcedSignalConfirmed = await signalProcessTree(task.child, true);
    if (
      process.platform === "win32"
      && forcedSignalConfirmed
      && task.status === "running"
    ) {
      await waitForChildClosed(task.child, this.terminateGraceMs);
      if (task.status === "running") {
        releaseChildStreams(task.child);
        this.settleTask(task, status, task.child.exitCode);
      }
      return;
    }
    if (await waitWithTimeout(task.completion, this.terminateGraceMs)) return;
    if (
      task.status === "running"
      && (task.child.exitCode !== null || task.child.signalCode !== null)
    ) {
      this.settleTask(
        task,
        status,
        task.child.exitCode,
        task.child.signalCode || undefined,
      );
      return;
    }
    throw new Error(
      `Background task ${task.id} did not exit after graceful and forced termination.`,
    );
  }

  private emitLifecycle(event: BackgroundTaskLifecycleEvent): void {
    try {
      this.onEvent?.(event);
    } catch {
      // Observability must never change process lifecycle behavior.
    }
  }

  private pruneRetainedTasks(): void {
    if (this.tasks.size < this.maxRetainedTasks) return;
    const terminal = [...this.tasks.values()]
      .filter((task) => task.status !== "running")
      .sort(compareOldestTask);
    while (this.tasks.size >= this.maxRetainedTasks && terminal.length > 0) {
      const task = terminal.shift();
      if (task) this.tasks.delete(task.id);
    }
    if (this.tasks.size >= this.maxRetainedTasks) {
      throw new Error(
        `Background task retention limit reached (${this.maxRetainedTasks}).`,
      );
    }
  }
}

function compareNewestTask(
  left: ManagedBackgroundTask,
  right: ManagedBackgroundTask,
): number {
  return right.startedAt - left.startedAt || right.sequence - left.sequence;
}

function compareOldestTask(
  left: ManagedBackgroundTask,
  right: ManagedBackgroundTask,
): number {
  return left.startedAt - right.startedAt || left.sequence - right.sequence;
}

export async function signalProcessTree(
  child: ChildProcess,
  force: boolean,
): Promise<boolean> {
  const pid = child.pid;
  if (!pid) return false;
  if (process.platform === "win32") {
    const taskkillResult = await new Promise<boolean>((resolve) => {
      execFile(
        "taskkill.exe",
        ["/pid", String(pid), "/t", ...(force ? ["/f"] : [])],
        HIDDEN_CHILD_PROCESS_OPTIONS,
        (error) => resolve(error === null),
      );
    });
    if (taskkillResult) return true;

    // Some managed Windows environments deny taskkill even for a process
    // owned by the current user. Keep the tree-kill contract useful there by
    // falling back to Node's same-process termination first, then the native
    // PowerShell process API. The PID is generated by Node, never model input.
    let childSignalSent: boolean;
    try {
      childSignalSent = child.kill(
        force ? "SIGKILL" : process.platform === "win32" ? "SIGINT" : "SIGTERM",
      );
    } catch {
      childSignalSent = false;
    }
    if (childSignalSent) return true;
    if (!force) return false;

    return new Promise<boolean>((resolve) => {
      const command = `Stop-Process -Id ${String(pid)} -Force -ErrorAction Stop`;
      execFile(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
        HIDDEN_CHILD_PROCESS_OPTIONS,
        (error) => resolve(error === null),
      );
    });
  }
  try {
    process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
    return true;
  } catch {
    try {
      return child.kill(force ? "SIGKILL" : "SIGTERM");
    } catch {
      // The task may have completed between the status check and the signal.
      return false;
    }
  }
}

/** Wait for Node to release a terminated Windows child and its stdio handles. */
async function waitForChildClosed(
  child: ChildProcess,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (closed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("close", onClose);
      resolve(closed);
    };
    const onClose = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("close", onClose);
  });
}

function releaseChildStreams(child: ChildProcess): void {
  child.stdin?.destroy();
  child.stdout?.destroy();
  child.stderr?.destroy();
}

async function waitWithTimeout(
  promise: Promise<unknown>,
  timeoutMs: number,
  abortSignal?: AbortSignal,
): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), timeoutMs);
        // This bounded wait is the foreground response for the caller. The
        // task process itself may already be gone, so the timer must stay ref'd.
      }),
      new Promise<boolean>((resolve) => {
        if (!abortSignal) return;
        if (abortSignal.aborted) {
          resolve(false);
          return;
        }
        abortListener = () => resolve(false);
        abortSignal.addEventListener("abort", abortListener, { once: true });
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
    if (abortListener) {
      abortSignal?.removeEventListener("abort", abortListener);
    }
  }
}

function normalizeOptionalTimeout(
  value: number | undefined,
): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.max(1_000, Math.min(24 * 60 * 60 * 1_000, Math.floor(value)));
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
