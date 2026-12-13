import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackgroundTaskRecord } from "@cobun-oven/shared";
import { BackgroundTaskJournal } from "./BackgroundTaskJournal.js";
import type { SessionEvent } from "../types.js";
import { it, expect } from "../../../../scripts/testing/support.mjs";

const sessionId = "sess-test-owner-123";
function running(id: string): BackgroundTaskRecord {
  return {
    id,
    sessionId,
    command: "node fixture",
    cwd: "fixture",
    status: "running",
    startedAt: new Date().toISOString(),
    durationMs: 0,
    exitCode: null,
    stdout: "",
    stderr: "",
    outputBytes: 0,
    droppedOutputBytes: 0,
    outputTruncated: false,
  };
}
it("preserves final receipts, bounds retained output and acknowledges only the observed outcome", () => {
  const dir = mkdtempSync(join(tmpdir(), "cobun-bg-journal-"));
  try {
    const journal = new BackgroundTaskJournal(dir, sessionId, () => []);
    const a = running("bg_0000000000000001"), b = running("bg_0000000000000002");
    journal.record(a, true);
    journal.record(b, true);
    expect(journal.recover(new Set([a.id, b.id]))).toEqual([]);
    journal.record({
      ...b,
      status: "failed",
      exitCode: 7,
      stdout: "q".repeat(12000),
      stderr: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456",
      outputBytes: 12000,
    }, true);
    const restored = journal.recover(new Set());
    expect(restored[0]).toMatchObject({
      notify: true,
      task: { id: a.id, status: "outcome_unknown", outputUnavailable: true, exitCode: null },
    });
    expect(restored[1]).toMatchObject({
      notify: true,
      task: { id: b.id, status: "failed", exitCode: 7, outputTruncated: true },
    });
    expect(restored[1].task.stdout.length).toBe(8192);
    expect(restored[1].task.stderr).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
    journal.acknowledge([{ id: a.id, status: "completed" }, restored[1].task]);
    expect(journal.recover(new Set()).map(r => r.notify)).toEqual([true, false]);
    journal.acknowledge([restored[0].task]);
    expect(journal.recover(new Set()).map(r => r.notify)).toEqual([false, false]);
    expect(() =>
      new BackgroundTaskJournal(dir, "wrong-session", () => []).record({
        ...a,
        sessionId: "wrong-session",
      }, true)
    ).toThrow("identity");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("imports previous lifecycle events and retains known exits without fabricating historical output", () => {
  const dir = mkdtempSync(join(tmpdir(), "cobun-bg-old-"));
  try {
    const a = running("bg_0000000000000001"), b = running("bg_0000000000000002");
    const event = (type: string, task: BackgroundTaskRecord): SessionEvent => ({
      id: "fixture",
      type,
      sessionId,
      createdAt: a.startedAt,
      payload: {
        taskId: task.id,
        sessionId,
        command: task.command,
        cwd: task.cwd,
        status: task.status,
        startedAt: task.startedAt,
        durationMs: task.durationMs,
        exitCode: task.exitCode,
        outputTruncated: false,
      },
    });
    const journal = new BackgroundTaskJournal(
      dir,
      sessionId,
      () => [
        event("background_task_started", a),
        event("background_task_started", b),
        event("background_task_completed", { ...b, status: "completed", exitCode: 0 }),
      ],
    );
    expect(journal.recover(new Set())).toMatchObject([
      { notify: true, task: { id: a.id, status: "outcome_unknown" } },
      {
        notify: false,
        task: { id: b.id, status: "completed", exitCode: 0, outputUnavailable: true },
      },
    ]);
    expect(new BackgroundTaskJournal(dir, sessionId, () => []).recover(new Set())).toHaveLength(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it.runIf(process.platform !== "win32")(
  "refuses a linked receipt file before reading or writing it",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "cobun-bg-link-"));
    try {
      const other = join(dir, "unrelated");
      writeFileSync(other, "keep");
      symlinkSync(other, join(dir, "background-tasks.sqlite"));
      expect(() => new BackgroundTaskJournal(dir, sessionId, () => []).recover(new Set())).toThrow(
        "Invalid session database file",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it("retains unread status after output eviction and pages acknowledgements across restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "cobun-bg-notices-"));
  const open = () => new BackgroundTaskJournal(dir, sessionId, () => []);
  try {
    const first = open();
    for (let n = 0; n < 258; n++) {
      const task = running("bg_" + n.toString(16).padStart(16, "0"));
      first.record(task, true);
      first.record({ ...task, status: "completed", exitCode: 0, stdout: "private result" }, true);
    }
    const second = open(), batch = second.pendingNotifications();
    expect(batch).toHaveLength(64);
    expect(batch[0]).toMatchObject({
      id: "bg_0000000000000000",
      status: "completed",
      outputUnavailable: true,
    });
    expect(batch[0]).not.toHaveProperty("stdout");
    expect(second.terminalReceipt(batch[0].id)).toMatchObject({
      stdout: "",
      outputUnavailable: true,
    });
    expect(second.terminalReceipt(batch[2].id)?.stdout).toBe("private result");
    second.acknowledge([{ id: batch[0].id, status: "failed" }]);
    expect(open().pendingNotifications()[0].id).toBe(batch[0].id);
    const delivered = new Set<string>();
    let rows = batch;
    while (rows.length) {
      for (const row of rows) {
        expect(delivered.has(row.id)).toBe(false);
        delivered.add(row.id);
      }
      second.acknowledge(rows);
      rows = open().pendingNotifications();
    }
    expect(delivered.size).toBe(258);
    expect(open().terminalReceipt(batch[0].id)).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("retains a newly completed long-running job after shorter jobs rotate its output window", () => {
  const dir = mkdtempSync(join(tmpdir(), "cobun-long-bg-"));
  try {
    const journal = new BackgroundTaskJournal(dir, sessionId, () => []);
    const long = running("bg_ffffffffffffffff");
    journal.record(long, true);
    for (let n = 0; n < 256; n++) {
      const task = running("bg_" + n.toString(16).padStart(16, "0"));
      journal.record(task, false);
      journal.record({ ...task, status: "completed", exitCode: 0 }, false);
    }
    const terminal = { ...long, status: "completed" as const, exitCode: 0, stdout: "late result" };
    journal.record(terminal, true);
    expect(journal.terminalReceipt(long.id)?.stdout).toBe("late result");
    journal.acknowledge([terminal]);
    journal.record(terminal, true);
    expect(journal.pendingNotifications()).toEqual([]);
    expect(() => journal.record({ ...terminal, exitCode: 1 }, true)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("upgrades version-one pending receipts without resurrecting acknowledged results", () => {
  const dir = mkdtempSync(join(tmpdir(), "cobun-bg-v1-"));
  try {
    const a = running("bg_0000000000000001"),
      b = running("bg_0000000000000002"),
      c = running("bg_0000000000000003");
    const db = new DatabaseSync(join(dir, "background-tasks.sqlite"));
    try {
      db.exec(
        "CREATE TABLE binding(session TEXT NOT NULL); CREATE TABLE receipts(id TEXT PRIMARY KEY, record TEXT NOT NULL, pending INTEGER NOT NULL); PRAGMA user_version=1",
      );
      db.prepare("INSERT INTO binding VALUES (?)").run(sessionId);
      const save = db.prepare("INSERT INTO receipts VALUES (?,?,?)");
      save.run(a.id, JSON.stringify({ ...a, status: "completed" }), 1);
      save.run(b.id, JSON.stringify({ ...b, status: "failed" }), 0);
      save.run(c.id, JSON.stringify(c), 1);
    } finally {
      db.close();
    }
    const journal = new BackgroundTaskJournal(dir, sessionId, () => []);
    expect(journal.pendingNotifications().map(n => n.id)).toEqual([a.id]);
    journal.recover(new Set());
    expect(journal.pendingNotifications().map(n => [n.id, n.status])).toEqual([
      [a.id, "completed"],
      [c.id, "outcome_unknown"],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reads committed outcomes without competing for the SQLite writer and rejects duplicate bindings", () => {
  const dir = mkdtempSync(join(tmpdir(), "cobun-bg-snapshot-"));
  try {
    let writes = 0;
    const journal = new BackgroundTaskJournal(
      {
        directory: dir,
        write: operation => {
          writes++;
          return operation();
        },
      },
      sessionId,
      () => [],
    );
    const task = running("bg_0000000000000001");
    journal.record(task, true);
    journal.record({ ...task, status: "completed", exitCode: 0 }, true);
    const db = new DatabaseSync(join(dir, "background-tasks.sqlite"));
    try {
      db.exec("BEGIN IMMEDIATE; DELETE FROM notifications");
      expect(journal.pendingNotifications().length).toBe(1);
      expect(journal.terminalReceipt(task.id)?.status).toBe("completed");
      expect(writes).toBe(2);
      db.exec("ROLLBACK; INSERT INTO binding SELECT * FROM binding");
      expect(() => journal.pendingNotifications()).toThrow(/identity/);
      expect(() => journal.recover(new Set())).toThrow(/identity/);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
