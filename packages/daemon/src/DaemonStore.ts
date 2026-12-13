import { DaemonTaskStorage, StoredTaskSchema, type StoredTask } from "./DaemonTaskStorage.js";
import {
  DaemonAdmissionUnconfirmed,
  DaemonAttemptConflict,
  DaemonClaimConflict,
  DaemonOwnershipEnded,
  DaemonStorageBusy,
  DaemonSubmissionConflict,
  DaemonTaskNotFound,
} from "./DaemonRequestError.js";
import { removeIdleExecutionGuard, reserveExecution } from "./DaemonExecutionGuard.js";
import { appendJournalEvent, DaemonJournalReader } from "./DaemonEventJournal.js";
import { z } from "zod";
import { createHash, randomBytes } from "crypto";
import { existsSync, realpathSync } from "fs";
import { basename, dirname, resolve } from "path";
import { generateId, redactSecrets, resolveSafePath } from "@cobun-oven/shared";
import {
  daemonTaskIdFromRandomBytes,
  DaemonEventSchema,
  DaemonLeaseIdSchema,
  DaemonTaskIdSchema,
  DaemonStartTaskSchema,
  DaemonSubmissionLookupSchema,
  type DaemonIdentity,
  DaemonTaskRecordSchema,
  MAX_DAEMON_EVENT_BYTES,
  MAX_DAEMON_EVENTS,
  MAX_DAEMON_TASKS,
  type DaemonEvent,
  type DaemonEventPage,
  type DaemonLeaseId,
  type DaemonStartTask,
  type DaemonSubmissionLookup,
  type DaemonTaskId,
  type DaemonTaskRecord,
  type DaemonTaskState,
  deriveDaemonFailureMetadata,
} from "./DaemonProtocol.js";

const LEASE_MS = 30_000;
type SubmissionIdentity = Pick<DaemonIdentity, "authMethod" | "issuer" | "id">;

/** Durable, bounded state for daemon-owned tasks and replayable events. */
export class DaemonStore {
  private readonly journalReader = new DaemonJournalReader();
  private readonly storage: DaemonTaskStorage;
  private readonly instanceId = `daemon_${randomBytes(16).toString("hex")}`;
  private readonly startedAt = new Date().toISOString();

  public constructor(rootDirectory: string) {
    this.storage = new DaemonTaskStorage(rootDirectory);
  }

  public initialize(): void {
    this.storage.initialize();
  }

  /** Open the task's launch transaction from its managed CLI process. */
  public static openInstructionLaunch(rawTicket: unknown, cwd: string) {
    const { file, generation } = z.object({
      file: z.string().min(1),
      generation: z.uuid(),
    }).parse(rawTicket);
    const tasks = dirname(file);
    const id = DaemonTaskIdSchema.parse(basename(file, ".execution.sqlite"));
    const store = new DaemonStore(dirname(tasks));
    store.storage.attach(id, file);
    const digest = createHash("sha256").update(generation).digest("hex");
    function transact<T>(operation: (task: StoredTask) => T): T {
      return store.storage.withTransitionLock(() => {
        const task = store.storage.readTask(id);
        if (
          !task || task.state !== "running" || store.leaseExpired(task)
          || task.executionDigest !== digest || realpathSync(task.cwd) !== realpathSync(cwd)
        )
          throw Error("This daemon execution no longer owns the task in this workspace.");
        return operation(task);
      });
    }
    return {
      ...transact(task => ({
        sessionId: task.pendingLaunch?.sessionId ?? task.sessionId,
        instructionId: task.sessionInstructionId,
      })),
      reserve(sessionId: string, historyRevision: string) {
        return transact(task => {
          if (
            task.sessionInstructionId || (task.sessionId && task.sessionId !== sessionId)
            || (task.pendingLaunch && task.pendingLaunch.sessionId !== sessionId)
          )
            throw Error("The daemon instruction is already bound to another launch.");
          if (task.pendingLaunch) return task.pendingLaunch;
          const pendingLaunch = {
            sessionId,
            instructionId: generateId("msg_user"),
            historyRevision,
          };
          store.updateTask(task, { pendingLaunch });
          return pendingLaunch;
        });
      },
      confirm(sessionId: string, instructionId: string) {
        transact(task => {
          if (
            !task.pendingLaunch && task.sessionId === sessionId
            && task.sessionInstructionId === instructionId
          ) return;
          if (
            task.pendingLaunch?.sessionId !== sessionId
            || task.pendingLaunch.instructionId !== instructionId
          )
            throw Error("The daemon instruction reservation has changed.");
          store.updateTask(task, {
            sessionId,
            sessionInstructionId: instructionId,
            pendingLaunch: undefined,
          });
        });
      },
    };
  }

  public watchTasks(changed: (id?: DaemonTaskId) => void) {
    return this.storage.watchTasks(changed);
  }

  public getInstanceId(): string {
    return this.instanceId;
  }

  public queueRevision(): string {
    return this.storage.queueRevision();
  }

  public get invalidRecords(): number {
    return this.storage.invalidRecords;
  }

  public createTask(input: DaemonStartTask): DaemonTaskRecord {
    return this.admitTask(input).task;
  }

  /** Atomically admit or replay a submission within its authenticated caller's namespace. */
  public admitTask(
    input: DaemonStartTask,
    identity?: SubmissionIdentity,
  ): { task: DaemonTaskRecord; replayed: boolean } {
    const { idempotencyKey, cwd, prompt, options } = DaemonStartTaskSchema.parse(input);
    const workspace = resolveSafePath(cwd, ".");
    // A keyed ID contains a lookup prefix and a fresh nonce. The record itself commits
    // the binding, and deleting it retires that particular task ID and its event cursor.
    const prefix = idempotencyKey && submissionPrefix(idempotencyKey, identity);
    let publishing = false;
    const admit = () => {
      const ids = this.storage.taskIds();
      const existing = prefix && findSubmissionId(ids, prefix);
      if (existing) {
        const task = this.requireTask(existing);
        assertSubmissionMatches(task, { cwd: workspace, prompt, options });
        return { task, replayed: true };
      }
      if (ids.length >= MAX_DAEMON_TASKS) {
        throw new Error(
          `Daemon task retention limit reached (${MAX_DAEMON_TASKS}); archive or remove completed tasks before starting another.`,
        );
      }
      const now = new Date().toISOString();
      const task = StoredTaskSchema.parse({
        schemaVersion: 1,
        id: prefix
          ? prefix + randomBytes(16).toString("hex")
          : daemonTaskIdFromRandomBytes(randomBytes(16)),
        cwd: workspace,
        prompt,
        options,
        state: "queued",
        attempt: 1,
        createdAt: now,
        updatedAt: now,
        eventCount: 0,
        journalBytes: 0,
      });
      publishing = true;
      this.writeRecord(task);
      return { task, replayed: false };
    };
    try {
      return this.storage.withTransitionLock(admit);
    } catch (error) {
      if (publishing) throw new DaemonAdmissionUnconfirmed(error);
      throw error;
    }
  }

  /** Read a caller's retained admission without creating or resuming a task. */
  public lookupSubmission(
    input: DaemonSubmissionLookup,
    identity?: SubmissionIdentity,
  ): DaemonTaskRecord | undefined {
    this.storage.assertInitialized();
    const request = DaemonSubmissionLookupSchema.parse(input);
    const id = findSubmissionId(
      this.storage.taskIds(),
      submissionPrefix(request.idempotencyKey, identity),
    );
    const task = id && this.storage.readTask(id);
    if (!task) return undefined;
    assertSubmissionMatches(task, { ...request, cwd: resolve(request.cwd) });
    return task;
  }

  public listTasks(limit = 100, state?: "queued"): DaemonTaskRecord[] {
    this.storage.assertInitialized();
    const boundedLimit = Math.max(1, Math.min(limit, MAX_DAEMON_TASKS));
    return this.storage.readRecords(state === "queued")
      .flatMap(task => this.leaseExpired(task) ? this.getTask(task.id) ?? [] : task)
      .filter(task => !state || state === task.state)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, boundedLimit);
  }

  public getTask(id: DaemonTaskId): DaemonTaskRecord | undefined {
    this.storage.assertInitialized();
    const task = this.storage.readTask(id);
    if (!task || !this.leaseExpired(task)) return task;
    try {
      return this.storage.withTransitionLock(() => {
        const current = this.storage.readTask(id);
        return current && this.recoverExpired(current);
      }, 0);
    } catch (error: unknown) {
      if (error instanceof DaemonStorageBusy) return task;
      throw error;
    }
  }

  /** Claim the record only. Schedulers use claimExecution to retain ownership through runner shutdown. */
  public claimTask(id: DaemonTaskId, pid = process.pid): DaemonTaskRecord {
    const execution = this.claimExecution(id, pid);
    if (!execution)
      throw Error(
        this.storage.readTask(id)?.error || "The previous task execution is still draining.",
      );
    execution.release();
    return execution.task;
  }

  /** Reserve actual runner lifetime as well as authority to publish this attempt's events. */
  public claimExecution(
    id: DaemonTaskId,
    pid = process.pid,
    options: { canClaim?: (task: DaemonTaskRecord) => boolean; lockTimeoutMs?: number } = {},
  ) {
    return this.storage.withTransitionLock(() => {
      const task = this.requireTask(id);
      if (task.state !== "queued") throw new DaemonClaimConflict(id);
      if (options.canClaim && !options.canClaim(task)) return undefined;
      let guard;
      try {
        guard = reserveExecution(this.storage.executionPath(id));
      } catch {
        const error =
          "Could not acquire the execution guard. Inspect the daemon task storage before resuming.";
        this.commitTerminal(task, {
          state: "failed",
          endedAt: new Date().toISOString(),
          error,
          ...deriveDaemonFailureMetadata("failed", { error }),
        });
        return undefined;
      }
      if (!guard) return undefined;
      try {
        const ownerLeaseId = `lease_${randomBytes(16).toString("hex")}`;
        const claimed = this.updateTask(task, {
          state: "running",
          executionDigest: createHash("sha256").update(guard.ticket.generation).digest("hex"),
          startedAt: task.startedAt ?? new Date().toISOString(),
          owner: {
            instanceId: this.instanceId,
            leaseId: ownerLeaseId,
            pid,
            startedAt: this.startedAt,
            leaseExpiresAt: new Date(Date.now() + LEASE_MS).toISOString(),
          },
        });
        return {
          task: claimed,
          ownerLeaseId,
          ticket: guard.ticket,
          release: () => {
            guard.release();
            if (!existsSync(this.storage.recordPath(id))) {
              try {
                this.storage.withTransitionLock(
                  () => removeIdleExecutionGuard(this.storage.executionPath(id)),
                  0,
                );
              } catch {
                // initialize() retries unused guard cleanup after an interrupted removal.
              }
            }
          },
        };
      } catch (error) {
        guard.release();
        throw error;
      }
    }, options.lockTimeoutMs);
  }

  public heartbeat(
    id: DaemonTaskId,
    leaseId: DaemonLeaseId,
    lockTimeoutMs?: number,
  ): DaemonTaskRecord {
    return this.storage.withTransitionLock(() => {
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
    }, lockTimeoutMs);
  }

  public finishTask(
    id: DaemonTaskId,
    state: Extract<
      DaemonTaskState,
      "completed" | "failed" | "aborted" | "canceled"
    >,
    options: {
      exitCode?: number;
      eventWriteFailed?: boolean;
      error?: string;
      sessionId?: string;
      ownerLeaseId?: DaemonLeaseId;
      lockTimeoutMs?: number;
    } = {},
    notify?: (event?: DaemonEvent) => void,
  ): DaemonTaskRecord {
    const result = this.storage.withTransitionLock(() => {
      const task = this.requireTask(id);
      if (
        (task.state === "running" || options.ownerLeaseId !== undefined)
        && (task.state !== "running" || !options.ownerLeaseId
          || task.owner?.instanceId !== this.instanceId
          || task.owner.leaseId !== options.ownerLeaseId)
      ) {
        throw new DaemonOwnershipEnded(id);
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
        ...(!task.sessionId && !task.pendingLaunch && options.sessionId
          ? { sessionId: options.sessionId }
          : {}),
        owner: undefined,
      }, options.eventWriteFailed);
    }, options.lockTimeoutMs);
    if ("event" in result) notify?.(result.event);
    return result.task;
  }

  public cancelTask(
    id: DaemonTaskId,
    notify?: (event?: DaemonEvent) => void,
    expectedAttempt?: number,
  ): DaemonTaskRecord {
    const result = this.storage.withTransitionLock(() => {
      const task = this.requireTask(id, expectedAttempt);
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

  public resumeTask(id: DaemonTaskId, expectedAttempt?: number): DaemonTaskRecord {
    return this.storage.withTransitionLock(() => {
      const task = this.requireTask(id, expectedAttempt);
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
    this.storage.assertInitialized();
    DaemonLeaseIdSchema.parse(leaseId);
    const task = this.storage.readTask(id);
    return (
      task?.state === "running"
      && !this.leaseExpired(task)
      && task.owner?.instanceId === this.instanceId
      && task.owner.leaseId === leaseId
    );
  }

  /** Remove one explicitly selected terminal task and its bounded journal. */
  public removeTask(id: DaemonTaskId): DaemonTaskRecord {
    return this.storage.withTransitionLock(() => {
      const task = this.requireTask(id);
      if (
        !["completed", "failed", "aborted", "canceled"].includes(task.state)
      ) {
        throw new Error(
          `Daemon task ${id} cannot be removed from ${task.state}; cancel it first.`,
        );
      }
      this.storage.remove(id);
      return task;
    });
  }

  public appendEvent(
    id: DaemonTaskId,
    type: string,
    payload: Record<string, unknown> = {},
    ownerLeaseId?: DaemonLeaseId,
    startedSessionId?: string,
  ): DaemonEvent | undefined {
    return this.storage.withTransitionLock(() => {
      const record = this.storage.readTask(id);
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
      // Only the runner identifies the root agent_start; nested events carry no binding.
      const binding = ownerLeaseId && startedSessionId && !task.pendingLaunch
          && (!task.sessionId || task.sessionId === startedSessionId)
        ? {
          sessionId: DaemonTaskRecordSchema.shape.sessionId.parse(startedSessionId),
          sessionInstructionId: task.sessionInstructionId
            ?? DaemonTaskRecordSchema.shape.sessionInstructionId.parse(payload.instructionId),
        }
        : undefined;
      const appended = this.writeEvent(task, type, payload);
      if (!appended) {
        if (!task.eventsTruncated || binding)
          this.updateTask(task, { ...binding, eventsTruncated: true });
        return undefined;
      }
      this.updateTask(task, {
        eventCount: appended.event.sequence,
        journalBytes: appended.journalBytes,
        ...binding,
      });
      return appended.event;
    });
  }

  /** The terminal event and record transition share the attempt lock. */
  private commitTerminal(
    task: StoredTask,
    patch: Partial<DaemonTaskRecord>,
    eventWriteFailed = false,
  ) {
    const updated = StoredTaskSchema.parse({
      ...task,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    let appended;
    try {
      appended = this.writeEvent(updated, "daemon_task_terminal", {
        state: updated.state,
        exitCode: updated.exitCode,
        ...(eventWriteFailed ? { eventWriteFailed } : {}),
      });
    } catch {
      // A damaged journal cannot prevent cancellation or release of task ownership.
    }
    if (appended) {
      updated.eventCount = appended.event.sequence;
      updated.journalBytes = appended.journalBytes;
    } else updated.eventsTruncated = true;
    this.writeRecord(updated);
    return { task: updated, event: appended?.event };
  }

  private writeEvent(task: StoredTask, type: string, payload: Record<string, unknown>) {
    if (task.eventsTruncated || task.eventCount >= MAX_DAEMON_EVENTS) return undefined;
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
    const journalBytes = appendJournalEvent(this.storage.eventsPath(task.id), task, event);
    return journalBytes === undefined ? undefined : { event, journalBytes };
  }

  public readEvents(id: DaemonTaskId, after = 0, limit = 200): DaemonEventPage {
    this.storage.assertInitialized();
    const task = this.storage.readTask(id);
    if (!task) throw new Error(`Daemon task not found: ${id}`);
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1)
      throw Error("Invalid daemon replay cursor or page size.");
    return this.journalReader.read(this.storage.eventsPath(id), task, after, Math.min(limit, 500));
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

  /** Each transition is synchronous. The kernel releases the writer lock on process exit. */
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
    this.storage.writeRecord(task);
  }

  private requireTask(id: DaemonTaskId, expectedAttempt?: number): StoredTask {
    DaemonTaskIdSchema.parse(id);
    const task = this.storage.readTask(id);
    if (!task) throw new DaemonTaskNotFound(id);
    if (expectedAttempt !== undefined && expectedAttempt !== task.attempt)
      throw new DaemonAttemptConflict(expectedAttempt, task.attempt);
    return this.recoverExpired(task);
  }
}

function submissionPrefix(key: string, identity?: SubmissionIdentity): string {
  return "task_" + createHash("sha256").update(JSON.stringify([
    identity?.authMethod,
    identity?.issuer,
    identity?.id,
    key,
  ])).digest("hex").slice(0, 32);
}

function findSubmissionId(ids: readonly DaemonTaskId[], prefix: string): DaemonTaskId | undefined {
  return ids.find(id => id.length === prefix.length + 32 && id.startsWith(prefix));
}

function assertSubmissionMatches(task: DaemonTaskRecord, request: DaemonStartTask): void {
  if (
    task.cwd !== request.cwd || task.prompt !== request.prompt
    || JSON.stringify(task.options) !== JSON.stringify(request.options)
  )
    throw new DaemonSubmissionConflict();
}

function boundPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  let raw: string;
  try {
    raw = redactSecrets(
      JSON.stringify(
        payload,
        (_key, value: unknown) => typeof value === "string" ? redactSecrets(value) : value,
      ),
    );
    if (Buffer.byteLength(raw) <= MAX_DAEMON_EVENT_BYTES)
      return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {
      truncated: true,
      summary: "Event payload was not JSON-serializable.",
    };
  }
  // JSON escaping the summary costs at most twice the bytes of the serialized input prefix.
  return {
    truncated: true,
    summary: Buffer.from(raw).subarray(0, (MAX_DAEMON_EVENT_BYTES - 128) / 2).toString("utf8"),
  };
}
