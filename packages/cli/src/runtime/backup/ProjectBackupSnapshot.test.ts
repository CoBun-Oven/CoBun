import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TurnReceiptStore } from "@cobun-oven/session";
import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { createProjectBackup, restoreProjectBackup } from "./ProjectBackup.js";

it("restores committed WAL pages, retries a changing file set and preserves a live turn owner", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-online-backup-"));
  const source = join(root, "source"), destination = join(root, "destination");
  const session = "sess_red-fox-123";
  const relativeDir = join(".cobun", "sessions", session);
  const data = join(source, ".cobun"), dbDir = join(source, relativeDir);
  mkdirSync(destination, { recursive: true });
  mkdirSync(dbDir, { recursive: true });
  const db = new DatabaseSync(join(dbDir, "input-queue.sqlite"));
  const receipt = (workspace: string) =>
    new TurnReceiptStore(workspace, ".cobun/sessions", session);
  const start = (workspace: string) => {
    const turn = receipt(workspace).claim("active_turn", "a".repeat(64), () => true);
    if (turn.kind !== "accepted") throw Error("Expected to admit a new turn");
    return turn;
  };
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE queue(item); INSERT INTO queue VALUES('saved')");
    db.exec("BEGIN IMMEDIATE; INSERT INTO queue VALUES('pending')");
    start(source).finish("completed");
    writeFileSync(join(data, "a.json"), "before");
    writeFileSync(join(data, "z.json"), "before");
    const reading = createProjectBackup(source);
    writeFileSync(join(data, "a.json"), "after");
    writeFileSync(join(data, "z.json"), "after");
    const bundle = await reading;
    expect(bundle.files.map(f => f.path)).toEqual([
      "a.json",
      "sessions/" + session + "/input-queue.sqlite",
      "sessions/" + session + "/turns/receipts.sqlite",
      "z.json",
    ]);
    const running = start(destination);
    try {
      expect(() => restoreProjectBackup(destination, bundle, { force: true })).toThrow(
        /turn is active/,
      );
      expect(receipt(destination).lookup()?.status).toBe("running");
      expect(existsSync(join(destination, ".cobun", "a.json"))).toBe(false);
    } finally {
      running.finish("aborted");
    }
    restoreProjectBackup(destination, bundle, { force: true });
    const restored = new DatabaseSync(join(destination, relativeDir, "input-queue.sqlite"));
    try {
      expect(restored.prepare("SELECT rowid,item FROM queue").all()).toEqual([{
        rowid: 1,
        item: "saved",
      }]);
    } finally {
      restored.close();
    }
    expect(readFileSync(join(destination, ".cobun", "a.json"), "utf8")).toBe("after");
    expect(readFileSync(join(destination, ".cobun", "z.json"), "utf8")).toBe("after");
    expect(receipt(destination).lookup()?.status).toBe("completed");
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const laterEdit of [false, true]) {
  it(`rolls back a failed install with a concurrent destination edit set to ${laterEdit}`, async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-restore-rollback-"));
    const data = join(root, ".cobun");
    mkdirSync(data);
    const first = join(data, "first");
    const second = join(data, "second");
    try {
      for (const path of [first, second]) writeFileSync(path, "from bundle");
      const bundle = await createProjectBackup(root);
      for (const path of [first, second]) writeFileSync(path, "original");
      const link = fs.linkSync;
      const hook = mock.method(fs, "linkSync", (source: string, destination: string) => {
        if (destination === second) {
          if (laterEdit) writeFileSync(first, "newer edit");
          throw Error("interrupted file install");
        }
        link(source, destination);
      });
      syncBuiltinESMExports();
      try {
        expect(() => restoreProjectBackup(root, bundle, { force: true })).toThrow(
          laterEdit ? /rollback was incomplete/ : /interrupted file install/,
        );
      } finally {
        hook.mock.restore();
        syncBuiltinESMExports();
      }
      expect(readFileSync(second, "utf8")).toBe("original");
      expect(readFileSync(first, "utf8")).toBe(laterEdit ? "newer edit" : "original");
      const transactions = fs.readdirSync(data).filter(name => name.startsWith(".restore-"));
      if (laterEdit) {
        expect(readFileSync(join(data, transactions[0], "previous", "first"), "utf8")).toBe(
          "original",
        );
        await expect(createProjectBackup(root)).rejects.toThrow(/requires recovery/);
      } else {
        expect(transactions).toEqual([]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

it("keeps an edit made between linking the restored file and recording installation", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-install-confirm-"));
  try {
    const data = join(root, ".cobun"), file = join(data, "target");
    mkdirSync(data);
    writeFileSync(file, "from bundle");
    const bundle = await createProjectBackup(root);
    writeFileSync(file, "original");
    const link = fs.linkSync;
    const hook = mock.method(fs, "linkSync", (a: string, b: string) => {
      link(a, b);
      if (b === file) writeFileSync(file, "concurrent writer");
    });
    syncBuiltinESMExports();
    try {
      expect(() => restoreProjectBackup(root, bundle, { force: true })).toThrow(
        /requires recovery/,
      );
    } finally {
      hook.mock.restore();
      syncBuiltinESMExports();
    }
    expect(readFileSync(file, "utf8")).toBe("concurrent writer");
    const transaction = fs.readdirSync(data).find(name => name.startsWith(".restore-v2-"))!;
    expect(readFileSync(join(data, transaction, "previous", "target"), "utf8")).toBe("original");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
