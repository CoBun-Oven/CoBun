import { appendJournalEvent, readJournalPage, MAX_JOURNAL_BYTES } from "./DaemonEventJournal.js";
import { z } from "zod";
import { randomBytes } from "crypto";
import { closeSync, constants, existsSync, lstatSync, openSync, readdirSync, rmSync } from "fs";
import { join, resolve } from "path";
import {
  ensurePrivateDirectory,
  readBoundedRegularFile,
  redactSecrets,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";
import {
  daemonTaskIdFromRandomBytes,
  DaemonEventSchema,
  DaemonLeaseIdSchema,
  DaemonTaskIdSchema,
  DaemonTaskRecordSchema,
  MAX_DAEMON_BODY_BYTES,
  MAX_DAEMON_EVENT_BYTES,
  MAX_DAEMON_EVENTS,
  MAX_DAEMON_TASKS,
  type DaemonEvent,
  type DaemonEventPage,
  type DaemonLeaseId,
  type DaemonStartTask,
  type DaemonTaskId,
  type DaemonTaskRecord,
  type DaemonTaskState,
  deriveDaemonFailureMetadata,
} from "./DaemonProtocol.js";

// Includes JSON escaping of every character in a maximum-length prompt.
const MAX_RECORD_BYTES = MAX_DAEMON_BODY_BYTES;
const StoredTaskSchema = DaemonTaskRecordSchema.extend({
  journalBytes: z.number().int().min(0).max(MAX_JOURNAL_BYTES).optional(),
});
type StoredTask = z.infer<typeof StoredTaskSchema>;
const LEASE_MS = 30_000;
const TASK_LOCK_STALE_MS = 30_000;

/** Durable, bounded state for daemon-owned tasks and replayable events. */
export class DaemonStore {
  private readonly tasksDirectory: string;
  private readonly instanceId = `daemon_${randomBytes(16).toString("hex")}`;
  private readonly startedAt = new Date().toISOString();
  private initialized = false;

  public constructor(private readonly rootDirectory: string) {
    this.tasksDirectory = resolve(rootDirectory, "tasks");
  }

  public initialize(): void {
    ensurePrivateDirectory(this.rootDirectory);
    ensurePrivateDirectory(this.tasksDirectory);
    this.assertDirectorySafe(this.rootDirectory);
    this.assertDirectorySafe(this.tasksDirectory);
    this.initialized = true;
    // Expired leases are recovered on inspection, scheduling and mutation.
  }

  public getInstanceId(): string {
    return this.instanceId;
  }

  public createTask(input: DaemonStartTask): DaemonTaskRecord {
    this.assertInitialized();
    if (this.readRecords().length >= MAX_DAEMON_TASKS) {
      throw new Error(
        `Daemon task retention limit reached (${MAX_DAEMON_TASKS}); archive or remove completed tasks before starting another.`,
      );
    }
    const now = new Date().toISOString();
    const task = StoredTaskSchema.parse({
      schemaVersion: 1,
      id: daemonTaskIdFromRandomBytes(randomBytes(16)),
      cwd: resolveSafePath(input.cwd, "."),
      prompt: input.prompt,
      options: input.options,
      state: "queued",
      attempt: 1,
      createdAt: now,
      updatedAt: now,
      eventCount: 0,
      journalBytes: 0,
    });
    this.writeRecord(task);
    return task;
  }

  public listTasks(limit = 100): DaemonTaskRecord[] {
    this.assertInitialized();
    const boundedLimit = Math.max(1, Math.min(limit, MAX_DAEMON_TASKS));
    return this.readRecords()
      .flatMap(task => this.leaseExpired(task) ? this.getTask(task.id) ?? [] : task)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, boundedLimit);
  }

  public getTask(id: DaemonTaskId): DaemonTaskRecord | undefined {
    this.assertInitialized();
    const task = this.readTask(id);
    if (!task || !this.leaseExpired(task)) return task;
    try {
      return this.withTaskLock(id, () => {
        const current = this.readTask(id);
        return current && this.recoverExpired(current);
      });
    } catch (error: unknown) {
      if (error instanceof Error && /busy in another process/.test(error.message)) return task;
      throw error;
    }
  }

  private readTask(id: DaemonTaskId): StoredTask | undefined {
    const path = this.recordPath(id);
    if (!existsSync(path)) return undefined;
    const raw = readBoundedRegularFile(path, MAX_RECORD_BYTES);
    if (raw === undefined) return undefined;
    return StoredTaskSchema.parse(JSON.parse(raw));
  }

  public claimTask(id: DaemonTaskId, pid = process.pid): DaemonTaskRecord {
    return this.withTaskLock(id, () => {
      const task = this.requireTask(id);
      if (task.state !== "queued") {
        throw new Error(`Daemon task ${id} is not queued.`);
      }
      return this.updateTask(task, {
        state: "running",
        startedAt: task.startedAt ?? new Date().toISOString(),
        owner: {
          instanceId: this.instanceId,
          leaseId: `lease_${randomBytes(16).toString("hex")}`,
          pid,
          startedAt: this.startedAt,
          leaseExpiresAt: new Date(Date.now() + LEASE_MS).toISOString(),
        },
      });
    });
  }

  public heartbeat(
    id: DaemonTaskId,
    leaseId: DaemonLeaseId,
  ): DaemonTaskRecord {
    return this.withTaskLock(id, () => {
      const task = this.requireTask(id);
      if (
        task.state !== "running"
        || task.owner?.instanceId !== this.instanceId
        || !leaseId || task.owner.leaseId !== leaseId
      ) {
        return task;
      }
      return this.updateTask(task, {
        owner: {
          ...task.owner,
          leaseExpiresAt: new Date(Date.now() + LEASE_MS).toISOString(),
        },
      });
    });
  }

  public finishTask(
    id: DaemonTaskId,
    state: Extract<
      DaemonTaskState,
      "completed" | "failed" | "aborted" | "canceled"
    >,
    options: {
      exitCode?: number;
      error?: string;
      sessionId?: string;
      ownerLeaseId?: DaemonLeaseId;
    } = {},
    notify?: (event?: DaemonEvent) => void,
  ): DaemonTaskRecord {
    const result = this.withTaskLock(id, () => {
      const task = this.requireTask(id);
      if (
        (task.state === "running" || options.ownerLeaseId !== undefined)
        && (task.state !== "running" || !options.ownerLeaseId
          || task.owner?.instanceId !== this.instanceId
          || task.owner.leaseId !== options.ownerLeaseId)
      ) {
        throw new Error(
          `Daemon task ${id} cannot be finished by a stale or missing ownership lease.`,
        );
      }
      if (task.state === state) return { task };
      if (!["queued", "running", "orphaned"].includes(task.state)) {
        throw new Error(`Daemon task ${id} is already terminal.`);
      }
      return this.commitTerminal(task, {
        state,
        endedAt: new Date().toISOString(),
        ...(options.exitCode === undefined
          ? {}
          : { exitCode: options.exitCode }),
        ...(options.error
          ? { error: redactSecrets(options.error).slice(0, 4_000) }
          : {}),
        ...deriveDaemonFailureMetadata(state, options),
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        owner: undefined,
      });
    });
    if ("event" in result) notify?.(result.event);
    return result.task;
  }

  public cancelTask(id: DaemonTaskId, notify?: (event?: DaemonEvent) => void): DaemonTaskRecord {
    const result = this.withTaskLock(id, () => {
      const task = this.requireTask(id);
      if (["completed", "failed", "aborted", "canceled"].includes(task.state)) {
        return { task };
      }
      return this.commitTerminal(task, {
        state: "canceled",
        endedAt: new Date().toISOString(),
        error: "Canceled by an authenticated daemon client.",
        failureCode: "canceled",
        retryable: false,
        recoveryHint: "Canceled explicitly. Resume the task only when you are ready to retry it.",
        owner: undefined,
      });
    });
    if ("event" in result) notify?.(result.event);
    return result.task;
  }

  public resumeTask(id: DaemonTaskId): DaemonTaskRecord {
    return this.withTaskLock(id, () => {
      const task = this.requireTask(id);
      if (
        task.state === "completed"
        || task.state === "running"
        || task.state === "queued"
      ) {
        throw new Error(
          `Daemon task ${id} cannot be resumed from ${task.state}.`,
        );
      }
      return this.updateTask(task, {
        state: "queued",
        attempt: task.attempt + 1,
        updatedAt: new Date().toISOString(),
        startedAt: undefined,
        endedAt: undefined,
        exitCode: undefined,
        error: undefined,
        failureCode: undefined,
        retryable: undefined,
        recoveryHint: undefined,
        owner: undefined,
      });
    });
  }

  /** Validate a lease without extending it; used before side-effect cleanup. */
  public ownsTask(id: DaemonTaskId, leaseId: DaemonLeaseId): boolean {
    const task = this.getTask(id);
    DaemonLeaseIdSchema.parse(leaseId);
    return (
      task?.state === "running"
      && task.owner?.instanceId === this.instanceId
      && task.owner.leaseId === leaseId
    );
  }

  /** Remove one explicitly selected terminal task and its bounded journal. */
  public removeTask(id: DaemonTaskId): DaemonTaskRecord {
    return this.withTaskLock(id, () => {
      const task = this.requireTask(id);
      if (
        !["completed", "failed", "aborted", "canceled"].includes(task.state)
      ) {
        throw new Error(
          `Daemon task ${id} cannot be removed from ${task.state}; cancel it first.`,
        );
      }
      rmSync(this.eventsPath(id), { force: true });
      rmSync(this.recordPath(id), { force: true });
      return task;
    });
  }

  public appendEvent(
    id: DaemonTaskId,
    type: string,
    payload: Record<string, unknown> = {},
    ownerLeaseId?: DaemonLeaseId,
  ): DaemonEvent | undefined {
    return this.withTaskLock(id, () => {
      const record = this.readTask(id);
      if (!record) {
        if (ownerLeaseId) return undefined;
        throw new Error(`Daemon task not found: ${id}`);
      }
      const task = this.recoverExpired(record);
      if (
        ownerLeaseId !== undefined
        && (task.state !== "running"
          || task.owner?.instanceId !== this.instanceId
          || task.owner.leaseId !== ownerLeaseId)
      ) {
        return undefined;
      }
      const appended = this.writeEvent(task, type, payload);
      if (!appended) return undefined;
      this.updateTask(task, {
        eventCount: appended.event.sequence,
        journalBytes: appended.journalBytes,
      });
      return appended.event;
    });
  }

  /** The terminal event and record transition share the attempt lock. */
  private commitTerminal(task: StoredTask, patch: Partial<DaemonTaskRecord>) {
    const updated = StoredTaskSchema.parse({
      ...task,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    let appended;
    try {
      appended = this.writeEvent(task, "daemon_task_terminal", {
        state: updated.state,
        exitCode: updated.exitCode,
      });
    } catch {
      // A damaged journal cannot prevent cancellation or release of task ownership.
    }
    if (appended) {
      updated.eventCount = appended.event.sequence;
      updated.journalBytes = appended.journalBytes;
    }
    this.writeRecord(updated);
    return { task: updated, event: appended?.event };
  }

  private writeEvent(task: StoredTask, type: string, payload: Record<string, unknown>) {
    if (task.eventCount >= MAX_DAEMON_EVENTS) return undefined;
    const sequence = task.eventCount + 1;
    const normalizedType = type
      .replace(/[^a-z0-9_:-]/gi, "_")
      .toLowerCase()
      .slice(0, 128);
    const event = DaemonEventSchema.parse({
      schemaVersion: 1,
      taskId: task.id,
      sequence,
      timestamp: new Date().toISOString(),
      type: normalizedType || "daemon_event",
      payload: boundPayload(payload),
    });
    const journalBytes = appendJournalEvent(this.eventsPath(task.id), task, event);
    return journalBytes === undefined ? undefined : { event, journalBytes };
  }

  public readEvents(id: DaemonTaskId, after = 0, limit = 200): DaemonEventPage {
    this.assertInitialized();
    const task = this.readTask(id);
    if (!task) throw new Error(`Daemon task not found: ${id}`);
    return readJournalPage(this.eventsPath(id), task, after, Math.min(limit, 500));
  }

  private leaseExpired(task: DaemonTaskRecord): boolean {
    return task.state === "running"
      && (!task.owner || Date.parse(task.owner.leaseExpiresAt) <= Date.now());
  }

  /** Called under the task lock after re-reading the current owner. */
  private recoverExpired(task: StoredTask): StoredTask {
    if (!this.leaseExpired(task)) return task;
    return this.updateTask(task, {
      state: "orphaned",
      endedAt: new Date().toISOString(),
      error:
        "The owning CoBun daemon stopped renewing its lease; resume explicitly to retry this task.",
      failureCode: "lease_expired",
      retryable: true,
      recoveryHint:
        "The previous daemon stopped renewing its lease. Inspect the workspace, then resume explicitly.",
      owner: undefined,
    });
  }

  /**
   * Serialize cross-process transitions with an exclusive lock file. The
   * record itself remains atomically replaced; stale locks are reclaimed only
   * after the bounded transition window, so a crashed daemon cannot wedge the
   * queue forever.
   */
  private withTaskLock<T>(id: DaemonTaskId, operation: () => T): T {
    const lockPath = join(
      this.tasksDirectory,
      `${DaemonTaskIdSchema.parse(id)}.lock`,
    );
    let descriptor: number;
    try {
      descriptor = openSync(
        lockPath,
        constants.O_CREAT
          | constants.O_EXCL
          | constants.O_WRONLY
          | (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") {
        try {
          const age = Date.now() - lstatSync(lockPath).mtimeMs;
          if (age > TASK_LOCK_STALE_MS) {
            rmSync(lockPath, { force: true });
            descriptor = openSync(
              lockPath,
              constants.O_CREAT
                | constants.O_EXCL
                | constants.O_WRONLY
                | (constants.O_NOFOLLOW ?? 0),
              0o600,
            );
          } else {
            throw new Error(`Daemon task ${id} is busy in another process.`);
          }
        } catch (staleError: unknown) {
          if (
            staleError instanceof Error
            && staleError.message.startsWith("Daemon task")
          ) {
            throw staleError;
          }
          throw new Error(`Daemon task ${id} is busy in another process.`);
        }
      } else {
        throw error;
      }
    }
    try {
      return operation();
    } finally {
      closeSync(descriptor);
      rmSync(lockPath, { force: true });
    }
  }

  private readRecords(): StoredTask[] {
    const records: StoredTask[] = [];
    for (const entry of readdirSync(this.tasksDirectory)) {
      if (!entry.endsWith(".json") || entry.includes("..")) continue;
      try {
        const raw = readBoundedRegularFile(join(this.tasksDirectory, entry), MAX_RECORD_BYTES);
        if (raw === undefined) continue;
        records.push(StoredTaskSchema.parse(JSON.parse(raw)));
      } catch {
        // A malformed record is ignored by list; a direct inspect reports it.
      }
    }
    return records;
  }

  private updateTask(
    task: DaemonTaskRecord,
    patch: Partial<StoredTask>,
  ): StoredTask {
    const updated = StoredTaskSchema.parse({
      ...task,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    this.writeRecord(updated);
    return updated;
  }

  private writeRecord(task: DaemonTaskRecord): void {
    replacePrivateFileAtomically(
      this.recordPath(task.id),
      `${JSON.stringify(task, null, 2)}\n`,
    );
  }

  private requireTask(id: DaemonTaskId): StoredTask {
    DaemonTaskIdSchema.parse(id);
    const task = this.readTask(id);
    if (!task) throw new Error(`Daemon task not found: ${id}`);
    return this.recoverExpired(task);
  }

  private recordPath(id: DaemonTaskId): string {
    const safe = DaemonTaskIdSchema.parse(id);
    return join(this.tasksDirectory, `${safe}.json`);
  }

  private eventsPath(id: DaemonTaskId): string {
    return join(
      this.tasksDirectory,
      `${DaemonTaskIdSchema.parse(id)}.events.jsonl`,
    );
  }

  private assertDirectorySafe(directory: string): void {
    const stats = lstatSync(directory);
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(
        `Daemon storage directory is not a regular directory: ${directory}`,
      );
    }
  }

  private assertInitialized(): void {
    if (!this.initialized)
      throw new Error("DaemonStore.initialize() is required before use.");
  }
}

function boundPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  let raw: string;
  try {
    raw = redactSecrets(JSON.stringify(payload));
  } catch {
    return {
      truncated: true,
      summary: "Event payload was not JSON-serializable.",
    };
  }
  if (Buffer.byteLength(raw) <= MAX_DAEMON_EVENT_BYTES)
    return JSON.parse(raw) as Record<string, unknown>;
  // JSON escaping the summary costs at most twice the bytes of the serialized input prefix.
  return {
    truncated: true,
    summary: Buffer.from(raw).subarray(0, (MAX_DAEMON_EVENT_BYTES - 128) / 2).toString("utf8"),
  };
}
