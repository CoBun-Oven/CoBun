import { existsSync, lstatSync, readdirSync, rmSync, watch } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  ensurePrivateDirectory,
  TaskInstructionIdSchema,
  tryAcquireLocalWriterLock,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
} from "@cobun-oven/shared";
import {
  DaemonTaskIdSchema,
  DaemonTaskRecordSchema,
  MAX_DAEMON_BODY_BYTES,
  MAX_DAEMON_TASKS,
  type DaemonTaskId,
  type DaemonTaskRecord,
} from "./DaemonProtocol.js";
import { DaemonStorageBusy } from "./DaemonRequestError.js";
import { removeIdleExecutionGuard } from "./DaemonExecutionGuard.js";
import { MAX_JOURNAL_BYTES } from "./DaemonEventJournal.js";

// Includes JSON escaping of every character in a maximum-length prompt.
const MAX_RECORD_BYTES = MAX_DAEMON_BODY_BYTES;
export const StoredTaskSchema = DaemonTaskRecordSchema.extend({
  executionDigest: z.string().length(64).optional(),
  pendingLaunch: z.object({
    sessionId: z.string().min(1).max(200),
    instructionId: TaskInstructionIdSchema,
    historyRevision: z.string().max(1024),
  }).optional(),
  journalBytes: z.number().int().min(0).max(MAX_JOURNAL_BYTES).optional(),
});
export type StoredTask = z.infer<typeof StoredTaskSchema>;

function directoryIdentity(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory()) throw Error("Daemon storage directory is not a regular directory.");
  return `${stat.dev}:${stat.ino}`;
}

/** Own the task directory, transition lock, record codec and orphan cleanup. */
export class DaemonTaskStorage {
  private readonly rootDirectory: string;
  private readonly tasksDirectory: string;
  private identity?: string;
  private invalidCount = 0;
  // Store only file identities. Prompts, results and ownership capabilities stay off this index.
  private terminalRevisions = new Map<DaemonTaskId, string>();

  constructor(root: string) {
    this.rootDirectory = resolve(root);
    this.tasksDirectory = join(this.rootDirectory, "tasks");
  }

  public get invalidRecords() {
    return this.invalidCount;
  }

  private directoryIdentity() {
    return directoryIdentity(this.rootDirectory) + "/" + directoryIdentity(this.tasksDirectory);
  }

  public initialize() {
    ensurePrivateDirectory(this.rootDirectory);
    directoryIdentity(this.rootDirectory);
    ensurePrivateDirectory(this.tasksDirectory);
    this.identity = this.directoryIdentity();
    try {
      this.withTransitionLock(() => {
        for (const file of readdirSync(this.tasksDirectory)) {
          const suffix = [".execution.sqlite", ".events.jsonl"].find(value => file.endsWith(value));
          if (!suffix) continue;
          const id = DaemonTaskIdSchema.safeParse(file.slice(0, -suffix.length));
          if (!id.success || existsSync(this.recordPath(id.data))) continue;
          this.cleanup(id.data);
        }
      });
    } catch (error) {
      this.identity = undefined;
      throw error;
    }
  }

  /** Child processes attach without creating directories or sweeping unrelated records. */
  public attach(id: DaemonTaskId, file: string) {
    if (file !== this.executionPath(id)) throw Error("Invalid daemon execution path.");
    this.identity = this.directoryIdentity();
    if (!existsSync(this.recordPath(id))) throw Error("Daemon task record is missing.");
  }

  public assertInitialized() {
    if (!this.identity) throw Error("DaemonStore.initialize() is required before use.");
    if (this.directoryIdentity() !== this.identity)
      throw Error("Daemon storage directory changed.");
  }

  /** Removing the record commits deletion. Initialization retries any leftover sidecars. */
  public remove(id: DaemonTaskId) {
    rmSync(this.recordPath(id), { force: true });
    this.cleanup(id);
  }

  private cleanup(id: DaemonTaskId) {
    try {
      rmSync(this.eventsPath(id), { force: true });
    } catch { /* Retry on startup. */ }
    try {
      removeIdleExecutionGuard(this.executionPath(id));
    } catch { /* Still draining. */ }
  }

  /** Watch atomic record replacements. Heartbeats remain authoritative if native watching is unavailable. */
  public watchTasks(changed: (id?: DaemonTaskId) => void): (() => void) | undefined {
    this.assertInitialized();
    try {
      const watcher = watch(this.tasksDirectory, { persistent: false }, (_event, file) => {
        if (!file) {
          changed();
          return;
        }
        if (!file.endsWith(".json")) return;
        const id = DaemonTaskIdSchema.safeParse(file.slice(0, -5));
        if (id.success) changed(id.data);
      });
      watcher.on("error", () => watcher.close());
      return () => watcher.close();
    } catch {
      return undefined;
    }
  }

  /** Record replacement changes the directory revision even without a watch event. */
  public queueRevision(): string {
    this.assertInitialized();
    const stat = lstatSync(this.tasksDirectory, { bigint: true });
    if (!stat.isDirectory()) throw Error("Daemon task storage is not a directory.");
    return `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`;
  }

  private recordRevision(path: string): string | undefined {
    const leaf = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!leaf) return undefined;
    if (!leaf.isFile() || leaf.nlink !== 1n)
      throw Error("Daemon task record must be a regular file.");
    return `${leaf.dev}:${leaf.ino}:${leaf.size}:${leaf.mtimeNs}:${leaf.ctimeNs}`;
  }

  public readTask(id: DaemonTaskId): StoredTask | undefined {
    const path = this.recordPath(id);
    if (!this.recordRevision(path)) return undefined;
    return this.decode(path, id);
  }

  private decode(path: string, id: DaemonTaskId) {
    const raw = readBoundedRegularFile(path, MAX_RECORD_BYTES);
    if (raw === undefined) return undefined;
    const task = StoredTaskSchema.parse(JSON.parse(raw));
    if (task.id !== id) throw Error("Invalid daemon task record identity.");
    return task;
  }

  public withTransitionLock<T>(operation: () => T, timeoutMs = 500): T {
    this.assertInitialized();
    const release = tryAcquireLocalWriterLock(
      join(this.tasksDirectory, "transitions.sqlite"),
      timeoutMs,
    );
    if (!release) throw new DaemonStorageBusy();
    try {
      return operation();
    } finally {
      release();
    }
  }

  public executionPath(id: DaemonTaskId) {
    return join(this.tasksDirectory, DaemonTaskIdSchema.parse(id) + ".execution.sqlite");
  }

  public taskIds(): DaemonTaskId[] {
    const ids: DaemonTaskId[] = [];
    for (const entry of readdirSync(this.tasksDirectory)) {
      if (!entry.endsWith(".json")) continue;
      const id = DaemonTaskIdSchema.safeParse(entry.slice(0, -5));
      if (id.success) ids.push(id.data);
    }
    return ids;
  }

  public readRecords(skipTerminal: boolean): StoredTask[] {
    const revisions = new Map<DaemonTaskId, string>();
    const records: StoredTask[] = [];
    let invalid = 0;
    for (const id of this.taskIds()) {
      try {
        const path = this.recordPath(id);
        const revision = this.recordRevision(path);
        if (!revision) continue;
        if (skipTerminal && this.terminalRevisions.get(id) === revision) {
          if (revisions.size < MAX_DAEMON_TASKS) revisions.set(id, revision);
          continue;
        }
        const task = this.decode(path, id);
        if (!task) continue;
        if (task.state !== "running" && task.state !== "queued") {
          if (revisions.size < MAX_DAEMON_TASKS && revision === this.recordRevision(path))
            revisions.set(id, revision);
          if (skipTerminal) continue;
        }
        records.push(task);
      } catch {
        invalid++;
        // A malformed record is ignored by list; a direct inspect reports it.
      }
    }
    this.terminalRevisions = revisions;
    this.invalidCount = invalid;
    return records;
  }

  public writeRecord(task: DaemonTaskRecord): void {
    const data = JSON.stringify(task) + "\n";
    if (Buffer.byteLength(data) > MAX_RECORD_BYTES) throw Error("Daemon task record is too large.");
    replacePrivateFileAtomically(this.recordPath(task.id), data);
  }

  public recordPath(id: DaemonTaskId): string {
    const safe = DaemonTaskIdSchema.parse(id);
    return join(this.tasksDirectory, `${safe}.json`);
  }

  public eventsPath(id: DaemonTaskId): string {
    return join(
      this.tasksDirectory,
      `${DaemonTaskIdSchema.parse(id)}.events.jsonl`,
    );
  }
}
