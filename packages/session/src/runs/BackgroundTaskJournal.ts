import type { DatabaseSync } from "node:sqlite";
import {
  BackgroundTaskRecordSchema,
  BackgroundTaskSummarySchema,
  type BackgroundTaskMetadata,
  type BackgroundTaskRecord,
  redactSecrets,
} from "@cobun-oven/shared";
import {
  matchesSessionBinding,
  sessionTransaction,
  openSessionDatabase,
  databaseAccess,
  type SessionDatabaseAccess,
} from "../storage/SessionDatabase.js";
import type { SessionEvent } from "../types.js";

const MAX_RECORDS = 256;

/** Record launch intent before dispatch and publish a terminal result in one SQLite transaction. */
export class BackgroundTaskJournal {
  private readonly access: SessionDatabaseAccess;
  constructor(
    location: string | SessionDatabaseAccess,
    private readonly sessionId: string,
    private readonly legacyEvents: () => SessionEvent[],
  ) {
    this.access = databaseAccess(location);
  }

  private legacy() {
    const tasks = new Map<string, BackgroundTaskRecord>();
    for (const event of this.legacyEvents()) {
      if (event.type !== "background_task_started" && event.type !== "background_task_completed")
        continue;
      const p = event.payload;
      if (!p || typeof p !== "object" || !("taskId" in p)) continue;
      const parsed = BackgroundTaskRecordSchema.safeParse({
        ...p,
        id: p.taskId,
        sessionId: this.sessionId,
        stdout: "",
        stderr: "",
        outputUnavailable: true,
        outputBytes: 0,
        droppedOutputBytes: 0,
      });
      if (parsed.success) tasks.set(parsed.data.id, parsed.data);
    }
    return [...tasks.values()].slice(-MAX_RECORDS);
  }

  private prepare(db: DatabaseSync, legacy?: BackgroundTaskRecord[]) {
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      db.exec(
        "CREATE TABLE binding (session TEXT NOT NULL); CREATE TABLE receipts (id TEXT PRIMARY KEY, record TEXT NOT NULL, pending INTEGER NOT NULL); PRAGMA user_version=1",
      );
      db.prepare("INSERT INTO binding VALUES (?)").run(this.sessionId);
      const insert = db.prepare("INSERT INTO receipts VALUES (?, ?, ?)");
      for (const item of legacy ?? this.legacy())
        insert.run(item.id, JSON.stringify(item), Number(item.status === "running"));
    } else if (
      (version !== 1 && version !== 2)
      || !matchesSessionBinding(db, this.sessionId)
    ) {
      throw Error("Invalid background task journal identity or version.");
    }
    if (version !== 2) {
      db.exec("CREATE TABLE notifications (id TEXT PRIMARY KEY, summary TEXT NOT NULL)");
      const insert = db.prepare("INSERT INTO notifications VALUES (?, ?)");
      for (
        const row of db.prepare(
          "SELECT id, record FROM receipts WHERE pending=1 AND json_extract(record,'$.status')!='running' ORDER BY rowid",
        ).iterate()
      ) {
        const notice = this.parseNotice(row);
        insert.run(notice.id, JSON.stringify(notice));
      }
      db.exec("PRAGMA user_version=2");
    }
  }

  /** Current journals use a shared snapshot for queries. Only migrations need to upgrade. */
  private transaction<T>(
    db: DatabaseSync,
    action: () => T,
    mode: "read" | "write" = "write",
    legacy?: BackgroundTaskRecord[],
  ): T {
    try {
      if (mode === "read") {
        const migrate = Symbol("migrate");
        const result = sessionTransaction(db, "read", () => {
          const version = db.prepare("PRAGMA user_version").get()?.user_version;
          if (version === 0 || version === 1) return migrate;
          if (version !== 2 || !matchesSessionBinding(db, this.sessionId))
            throw Error("Invalid background task journal identity or version.");
          return action();
        });
        if (result !== migrate) return result;
      }
      return this.access.write(() => sessionTransaction(db, "write", () => {
        this.prepare(db, legacy);
        return action();
      }));
    } finally {
      db.close();
    }
  }

  private parseNotice(row: { id?: unknown; record?: unknown }): BackgroundTaskMetadata {
    const notice = BackgroundTaskSummarySchema.parse(JSON.parse(String(row.record)));
    if (notice.id !== row.id || notice.sessionId !== this.sessionId || notice.status === "running")
      throw Error("Invalid background notification binding.");
    return notice;
  }

  /** Read the oldest undelivered statuses independently of retained command output. */
  public pendingNotifications(): BackgroundTaskMetadata[] {
    const db = openSessionDatabase(this.access.directory, "background-tasks.sqlite", false);
    if (!db) return [];
    return this.transaction(
      db,
      () =>
        db.prepare(
          "SELECT n.id, n.summary AS record, r.id IS NULL AS evicted FROM notifications n LEFT JOIN receipts r ON n.id=r.id ORDER BY n.rowid LIMIT 64",
        ).all()
          .map(row =>
            row.evicted
              ? { ...this.parseNotice(row), outputUnavailable: true }
              : this.parseNotice(row)
          ),
      "read",
    );
  }

  /** Recover a session-bound terminal result by ID even after the live output cache rotates. */
  public terminalReceipt(id: string): BackgroundTaskRecord | undefined {
    const db = openSessionDatabase(this.access.directory, "background-tasks.sqlite", false);
    if (!db) return;
    return this.transaction(db, () => {
      const row = db.prepare("SELECT record FROM receipts WHERE id=?").get(id);
      if (row) {
        const task = BackgroundTaskRecordSchema.parse(JSON.parse(String(row.record)));
        if (task.id !== id || task.sessionId !== this.sessionId)
          throw Error("Invalid background task receipt binding.");
        return task.status === "running" ? undefined : task;
      }
      const notice = db.prepare("SELECT id, summary AS record FROM notifications WHERE id=?").get(
        id,
      );
      if (notice)
        return {
          ...this.parseNotice(notice),
          command: "",
          cwd: "",
          stdout: "",
          stderr: "",
          outputUnavailable: true,
        };
    }, "read");
  }

  private queueNotice(db: DatabaseSync, task: BackgroundTaskRecord): void {
    db.prepare("INSERT INTO notifications VALUES (?, ?)").run(
      task.id,
      JSON.stringify(BackgroundTaskSummarySchema.parse(task)),
    );
  }

  public record(task: BackgroundTaskRecord, notify: boolean): void {
    if (task.sessionId !== this.sessionId) throw Error("Background task session mismatch.");
    const stdout = redactSecrets(task.stdout).slice(-8192);
    const stderr = redactSecrets(task.stderr).slice(-8192);
    const saved = BackgroundTaskRecordSchema.parse({
      ...task,
      command: redactSecrets(task.command).slice(0, 4096),
      stdout,
      stderr,
      outputTruncated: task.outputTruncated || stdout.length < task.stdout.length
        || stderr.length < task.stderr.length,
    });
    const db = openSessionDatabase(this.access.directory, "background-tasks.sqlite", true)!;
    this.transaction(db, () => {
      const serialized = JSON.stringify(saved);
      if (saved.status !== "running") {
        // Reinsert at completion so a long-running job gets a full retention window.
        const closed = db.prepare(
          "DELETE FROM receipts WHERE id=? AND json_extract(record, '$.status')='running'",
        ).run(saved.id);
        if (!closed.changes) {
          // Retrying a commit with a lost confirmation must preserve any acknowledgement.
          const prior = db.prepare("SELECT record FROM receipts WHERE id=?").get(saved.id);
          if (prior?.record === serialized) return;
          throw Error("The background task has no open launch receipt.");
        }
      }
      db.prepare("INSERT INTO receipts VALUES (?, ?, ?)").run(saved.id, serialized, Number(notify));
      if (notify && saved.status !== "running") this.queueNotice(db, saved);
      db.prepare(
        "DELETE FROM receipts WHERE rowid IN (SELECT rowid FROM receipts WHERE json_extract(record, '$.status') != 'running' ORDER BY rowid DESC LIMIT -1 OFFSET ?)",
      ).run(MAX_RECORDS);
    });
  }

  /** Only the session owner may classify missing handles. Preserve current-runtime tasks on a chat switch. */
  public recover(live: ReadonlySet<string>): { task: BackgroundTaskRecord; notify: boolean }[] {
    let legacy: BackgroundTaskRecord[] | undefined;
    let db = openSessionDatabase(this.access.directory, "background-tasks.sqlite", false);
    if (!db) {
      legacy = this.legacy();
      if (!legacy.length) return [];
      db = openSessionDatabase(this.access.directory, "background-tasks.sqlite", true)!;
    }
    const connection = db;
    return this.transaction(
      db,
      () => {
        const results = [];
        for (
          const row of connection.prepare("SELECT id, record, pending FROM receipts ORDER BY rowid")
            .all()
        ) {
          if (live.has(String(row.id))) continue;
          const task = BackgroundTaskRecordSchema.parse(JSON.parse(String(row.record)));
          if (task.id !== row.id || task.sessionId !== this.sessionId)
            throw Error("Invalid background task receipt binding.");
          if (task.status === "running") {
            task.status = "outcome_unknown";
            task.durationMs = null;
            task.outputUnavailable = true;
            if (row.pending === 1) this.queueNotice(connection, task);
            connection.prepare("UPDATE receipts SET record=? WHERE id=?").run(
              JSON.stringify(task),
              task.id,
            );
          }
          results.push({ task, notify: row.pending === 1 });
        }
        return results;
      },
      "write",
      legacy,
    );
  }

  public acknowledge(tasks: readonly Pick<BackgroundTaskRecord, "id" | "status">[]): void {
    if (!tasks.length) return;
    const db = openSessionDatabase(this.access.directory, "background-tasks.sqlite", false);
    if (!db) return;
    this.transaction(db, () => {
      const ack = db.prepare(
        "UPDATE receipts SET pending=0 WHERE id=? AND json_extract(record, '$.status') = ?",
      );
      const remove = db.prepare(
        "DELETE FROM notifications WHERE id=? AND json_extract(summary,'$.status')=?",
      );
      for (const task of tasks)
        if (task.status !== "running") {
          ack.run(task.id, task.status);
          remove.run(task.id, task.status);
        }
    });
  }
}
