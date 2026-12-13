import {
  BackgroundTaskSummarySchema,
  BackgroundTaskRecordSchema,
  redactSecrets,
} from "@cobun-oven/shared";
import type {
  BackgroundTaskRuntimeOptions,
  BackgroundTaskSnapshot,
  BackgroundTaskSummary,
  BackgroundTaskStatus,
} from "./Contracts.js";
import type { CommandProcess } from "./CommandProcess.js";
import type { TaskOutput } from "./TaskOutput.js";
import type { BackgroundCommandScope } from "./CommandAdmission.js";
import { TerminalReceipts } from "./TerminalReceipts.js";
const MAX_VOLATILE_NOTIFICATIONS = 256;
const notificationReceipt = BackgroundTaskSummarySchema.pick({ id: true, status: true });
export interface ManagedBackgroundTask {
  owner?: BackgroundCommandScope;
  notifyOnCompletion: boolean;
  noticePersisted?: boolean;
  release?: () => void;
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
  process?: CommandProcess;
  output: TaskOutput;
  waiters: Set<() => void>;
}

interface RestoredTask {
  id: string;
  sessionId: string;
  sequence: number;
  startedAt: number;
  status: Exclude<BackgroundTaskStatus, "running">;
  saved: BackgroundTaskSnapshot;
}
export type TaskEntry = ManagedBackgroundTask | RestoredTask;

/** Own retained results and notification delivery independently of process handles. */
export class TaskHistory {
  private nextTaskSequence = 0;
  private readonly tasks = new Map<string, TaskEntry>();
  private readonly receipts: TerminalReceipts;
  private readonly notifications = new Map<string, BackgroundTaskSummary>();
  private readonly pendingOnDisk = new Set<string>();

  constructor(
    private readonly journal: BackgroundTaskRuntimeOptions["journal"],
    private readonly maxRetainedTasks: number,
  ) {
    this.receipts = new TerminalReceipts(journal);
  }
  entries() {
    return [...this.tasks.values()];
  }
  register(task: ManagedBackgroundTask): void {
    task.sequence = ++this.nextTaskSequence;
    this.tasks.set(task.id, task);
  }
  forget(tasks: TaskEntry[]): void {
    for (const task of tasks) if (this.tasks.get(task.id) === task) this.tasks.delete(task.id);
  }
  flush(sessionId?: string): void {
    this.receipts.flush(sessionId);
  }
  recordFailure(record: BackgroundTaskSnapshot, notify: boolean, release?: () => void): void {
    this.receipts.save({
      record,
      notify,
      release,
      persisted: hasOutbox => {
        if (notify && hasOutbox) this.pendingOnDisk.add(record.sessionId);
      },
    });
  }
  prepareLaunch(sessionId: string, notify: boolean, activeCount: number): void {
    // Resolve this session's uncertain receipts before admitting another side effect.
    this.receipts.flush(sessionId);
    // A standalone runtime has no durable queue to spill unread notices to.
    if (
      notify && !this.journal && this.notifications.size + activeCount >= MAX_VOLATILE_NOTIFICATIONS
    ) {
      const unread = [...this.notifications.values()].filter(n => n.sessionId === sessionId).length;
      const producing =
        [...this.tasks.values()].filter(t =>
          t.sessionId === sessionId && t.status === "running" && !("saved" in t)
          && t.notifyOnCompletion
        ).length;
      if (unread + producing >= MAX_VOLATILE_NOTIFICATIONS)
        throw Error(
          "Read pending background notifications before starting more tasks in this session.",
        );
    }
    this.pruneRetainedTasks();
  }
  clearNotices(sessionId: string): void {
    for (const notice of this.notifications.values())
      if (notice.sessionId === sessionId) this.notifications.delete(notice.id);
    this.pendingOnDisk.delete(sessionId);
  }
  recordTerminal(task: ManagedBackgroundTask, snapshot: BackgroundTaskSnapshot): void {
    this.receipts.save({
      record: { ...snapshot },
      notify: task.notifyOnCompletion,
      release: task.release,
      persisted: hasOutbox => {
        task.noticePersisted = hasOutbox;
      },
    });
    task.release = undefined;
    if (task.notifyOnCompletion) this.notifications.set(task.id, this.summary(task));
  }
  /** Restore durable results only after the caller holds this session's writer lock. */
  public restoreSession(sessionId: string, delivered: ReadonlySet<string>): void {
    const journal = this.journal?.(sessionId);
    if (!journal) return;
    const live = new Set(
      [...this.tasks.values()].filter(t => t.sessionId === sessionId && !("saved" in t)).map(t =>
        t.id
      ),
    );
    this.receipts.flush(sessionId);
    const ids = new Set(live);
    const records = journal.recover(live).map(({ task, notify }) => {
      const saved = BackgroundTaskRecordSchema.parse(task);
      const existing = this.tasks.get(saved.id);
      if (
        saved.status === "running" || saved.sessionId !== sessionId || ids.has(saved.id)
        || (existing && existing.sessionId !== sessionId)
      )
        throw Error("Invalid recovered background task identity or status.");
      ids.add(saved.id);
      return { task: saved, notify };
    });
    if (journal.pendingNotifications) this.pendingOnDisk.add(sessionId);
    // Restored results belong to the open chat. Keep their bounded window
    // independent of live tasks in other chats, even at the concurrency limit.
    for (const entry of this.tasks.values()) {
      if ("saved" in entry) {
        this.tasks.delete(entry.id);
        this.notifications.delete(entry.id);
      }
    }
    const retainedFrom = Math.max(0, records.length - this.maxRetainedTasks);
    for (const [index, { task, notify }] of records.entries()) {
      if (task.status === "running") throw Error("Unexpected active receipt.");
      if (index >= retainedFrom)
        this.tasks.set(task.id, {
          id: task.id,
          sessionId,
          sequence: ++this.nextTaskSequence,
          startedAt: Date.parse(task.startedAt),
          status: task.status,
          saved: task,
        });
      if (!notify || delivered.has(task.id + ":" + task.status)) continue;
      if (index >= retainedFrom || !journal.pendingNotifications)
        this.notifications.set(task.id, BackgroundTaskSummarySchema.parse(task));
    }
    this.acknowledgeDelivered(sessionId, delivered);
  }

  /** Retire committed history markers, including notices whose output has already expired. */
  public acknowledgeDelivered(sessionId: string, markers: ReadonlySet<string>): void {
    const receipts = [];
    for (const marker of markers) {
      const [id, status, extra] = marker.split(":");
      if (extra !== undefined) continue;
      const result = notificationReceipt.safeParse({ id, status });
      if (result.success && result.data.status !== "running") receipts.push(result.data);
    }
    if (receipts.length) this.acknowledgeNotifications(sessionId, receipts);
  }

  public acknowledgeNotifications(
    sessionId: string,
    tasks: readonly Pick<BackgroundTaskSnapshot, "id" | "status">[],
  ): void {
    this.receipts.flush(sessionId);
    this.journal?.(sessionId).acknowledge(tasks);
    for (const { id, status } of tasks) {
      const entry = this.notifications.get(id);
      if (entry?.sessionId === sessionId && entry.status === status) this.notifications.delete(id);
    }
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

  /** Peek at terminal metadata until its delivery to session history is acknowledged. */
  public pendingNotifications(sessionId: string): BackgroundTaskSummary[] {
    this.receipts.flush(sessionId);
    const pending = new Map<string, BackgroundTaskSummary>();
    if (this.pendingOnDisk.has(sessionId)) {
      const saved = this.journal?.(sessionId).pendingNotifications?.() ?? [];
      for (const item of saved.slice(0, 64)) {
        const summary = BackgroundTaskSummarySchema.parse(item);
        if (summary.sessionId !== sessionId || summary.status === "running")
          throw Error("Invalid persisted task notification.");
        pending.set(summary.id, summary);
      }
      if (!saved.length) this.pendingOnDisk.delete(sessionId);
    }
    for (const notice of this.notifications.values()) {
      if (pending.size >= 64) break;
      if (notice.sessionId === sessionId && !pending.has(notice.id)) pending.set(notice.id, notice);
    }
    return [...pending.values()].map(notice => ({ ...notice }));
  }

  public drainNotifications(sessionId: string): BackgroundTaskSnapshot[] {
    const pending = this.pendingNotifications(sessionId);
    const snapshots = pending.map(notice =>
      this.snapshot(this.requireTask(sessionId, notice.id, notice))
    );
    if (pending.length) this.acknowledgeNotifications(sessionId, pending);
    return snapshots;
  }

  selectTasks(
    sessionId: string,
    taskIds?: string[],
  ): TaskEntry[] {
    if (!taskIds || taskIds.length === 0) {
      return [...this.tasks.values()]
        .filter((task) => task.sessionId === sessionId)
        .sort(compareNewestTask);
    }
    return taskIds.map((taskId) => this.requireTask(sessionId, taskId));
  }

  requireTask(
    sessionId: string,
    taskId: string,
    notice = this.notifications.get(taskId),
  ): TaskEntry {
    const task = this.tasks.get(taskId);
    if (!task) {
      const saved = this.journal?.(sessionId).terminalReceipt?.(taskId)
        ?? (notice?.sessionId === sessionId
          ? { ...notice, command: "", cwd: "", stdout: "", stderr: "", outputUnavailable: true }
          : undefined);
      if (
        saved && saved.id === taskId && saved.sessionId === sessionId && saved.status !== "running"
      )
        return {
          id: taskId,
          sessionId,
          sequence: 0,
          startedAt: Date.parse(saved.startedAt),
          status: saved.status,
          saved,
        };
    }
    if (!task || task.sessionId !== sessionId) {
      throw new Error(`Background task not found in this session: ${taskId}`);
    }
    return task;
  }

  snapshot(task: TaskEntry): BackgroundTaskSnapshot {
    if ("saved" in task) return { ...task.saved };
    const { stdout, stderr } = task.output.read();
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
      outputBytes: task.output.size,
      droppedOutputBytes: task.output.dropped,
      outputTruncated: task.output.dropped > 0,
    };
  }

  private summary(task: TaskEntry): BackgroundTaskSummary {
    if ("saved" in task) return BackgroundTaskSummarySchema.parse(task.saved);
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
      outputBytes: task.output.size,
      droppedOutputBytes: task.output.dropped,
      outputTruncated: task.output.dropped > 0,
    };
  }

  private pruneRetainedTasks(): void {
    const owned = [...this.tasks.values()].filter((task): task is ManagedBackgroundTask =>
      !("saved" in task)
    );
    if (owned.length < this.maxRetainedTasks) return;
    const oldest =
      owned.filter(task => task.status !== "running" && !this.receipts.hasPending(task.id))
        .sort(compareOldestTask)[0];
    if (!oldest) throw Error(`Background task retention limit reached (${this.maxRetainedTasks}).`);
    this.tasks.delete(oldest.id);
    const notice = this.notifications.get(oldest.id);
    if (!notice) return;
    if (oldest.noticePersisted) {
      this.pendingOnDisk.add(oldest.sessionId);
      this.notifications.delete(oldest.id);
    } else {
      this.notifications.set(oldest.id, { ...notice, outputUnavailable: true });
    }
  }
}

function compareNewestTask(
  left: TaskEntry,
  right: TaskEntry,
): number {
  return right.startedAt - left.startedAt || right.sequence - left.sequence;
}

function compareOldestTask(
  left: TaskEntry,
  right: TaskEntry,
): number {
  return left.startedAt - right.startedAt || left.sequence - right.sequence;
}
