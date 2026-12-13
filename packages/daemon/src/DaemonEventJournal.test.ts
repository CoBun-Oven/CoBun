import { appendFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../scripts/testing/support.mjs";
import { appendJournalEvent, DaemonJournalReader } from "./DaemonEventJournal.js";
import { DaemonStore } from "./DaemonStore.js";
import { MAX_DAEMON_EVENTS, type DaemonEvent } from "./DaemonProtocol.js";

it("ignores an interrupted append and resumes at the committed boundary for both record formats", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-journal-"));
  try {
    for (const legacy of [true, false]) {
      const path = join(root, String(legacy) + ".jsonl");
      const first: DaemonEvent = {
        schemaVersion: 1,
        taskId: "task_" + "a".repeat(32),
        sequence: 1,
        timestamp: new Date().toISOString(),
        type: "started",
        payload: { label: "任务" },
      };
      const size = appendJournalEvent(path, { eventCount: 0 }, first);
      const cursor = { eventCount: 1, journalBytes: legacy ? undefined : size };
      appendFileSync(path, '{"sequence":2,"unfinished":');
      expect(new DaemonJournalReader().read(path, cursor, 0, 10).events).toEqual([first]);
      const second = { ...first, sequence: 2, type: "completed" };
      const end = appendJournalEvent(path, cursor, second);
      expect(
        new DaemonJournalReader().read(path, { eventCount: 2, journalBytes: end }, 0, 10).events,
      ).toEqual([
        first,
        second,
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("marks a retained prefix at the event quota and keeps its cursor across a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-retained-"));
  try {
    const store = new DaemonStore(root);
    store.initialize();
    const task = store.createTask({
      cwd: root,
      prompt: "bounded replay",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    const lines = Array.from({ length: MAX_DAEMON_EVENTS - 1 }, (_, i) =>
      JSON.stringify({
        schemaVersion: 1,
        taskId: task.id,
        type: "progress",
        timestamp: task.createdAt,
        sequence: i + 1,
        payload: {},
      }) + "\n").join("");
    const recordPath = join(root, "tasks", task.id + ".json");
    writeFileSync(join(root, "tasks", task.id + ".events.jsonl"), lines);
    writeFileSync(
      recordPath,
      JSON.stringify({
        ...task,
        eventCount: MAX_DAEMON_EVENTS - 1,
        journalBytes: Buffer.byteLength(lines),
      }),
    );
    expect(store.appendEvent(task.id, "last")?.sequence).toBe(MAX_DAEMON_EVENTS);
    expect(store.appendEvent(task.id, "beyond_limit")).toBeUndefined();
    expect(store.cancelTask(task.id)).toMatchObject({
      state: "canceled",
      eventsTruncated: true,
      eventCount: MAX_DAEMON_EVENTS,
    });
    const reopened = new DaemonStore(root);
    reopened.initialize();
    expect(reopened.readEvents(task.id, 0, 1).resyncRequired).toBe(false);
    const tail = reopened.readEvents(task.id, MAX_DAEMON_EVENTS - 2);
    expect(tail.events.map(event => event.type)).toEqual(["progress", "last"]);
    expect(tail.resyncRequired).toBe(true);
    expect(reopened.readEvents(task.id, MAX_DAEMON_EVENTS).resyncRequired).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
