import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawnTaskProcess } from "@cobun-oven/shared";
import { it, expect } from "../../../scripts/testing/support.mjs";
import { reserveExecution, removeIdleExecutionGuard } from "./DaemonExecutionGuard.js";

it("rejects a delayed supervisor from a previous generation before starting its worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-execution-guard-"));
  const file = join(root, "task_" + "a".repeat(32) + ".execution.sqlite");
  try {
    const first = reserveExecution(file)!;
    try {
      expect(reserveExecution(file)).toBeUndefined();
      removeIdleExecutionGuard(file);
      expect(existsSync(file)).toBe(true);
    } finally {
      first.release();
    }
    const second = reserveExecution(file)!;
    try {
      const worker = spawnTaskProcess(process.execPath, [
        "-e",
        "require('fs').writeFileSync('ran','yes')",
      ], {
        cwd: root,
        env: {},
        executionTicket: first.ticket,
      });
      worker.stdin.end();
      expect((await once(worker, "close"))[0]).toBe(1);
      expect(existsSync(join(root, "ran"))).toBe(false);
    } finally {
      second.release();
    }
    removeIdleExecutionGuard(file);
    expect(existsSync(file)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects a journal mode that permits simultaneous readers and exclusive writers", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-execution-mode-"));
  try {
    const file = join(root, "guard.sqlite");
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA journal_mode=WAL");
    } finally {
      db.close();
    }
    expect(() => reserveExecution(file)).toThrow(/journal mode/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
