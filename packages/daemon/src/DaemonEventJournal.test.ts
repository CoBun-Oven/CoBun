import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../scripts/testing/support.mjs";
import { appendJournalEvent, readJournalPage } from "./DaemonEventJournal.js";
import type { DaemonEvent } from "./DaemonProtocol.js";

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
      expect(readJournalPage(path, cursor, 0, 10).events).toEqual([first]);
      const second = { ...first, sequence: 2, type: "completed" };
      const end = appendJournalEvent(path, cursor, second);
      expect(readJournalPage(path, { eventCount: 2, journalBytes: end }, 0, 10).events).toEqual([
        first,
        second,
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
