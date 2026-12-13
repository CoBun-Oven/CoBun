import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { SessionStore } from "@cobun-oven/session";
import {
  type ProjectBackupBundle,
  restoreProjectBackup,
  inspectProjectBackup,
  writeProjectBackup,
} from "./ProjectBackup.js";

const path = "sessions/sess_red-fox-123/input-queue.sqlite";
function file(path: string, bytes: Buffer) {
  return {
    path,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    content: bytes.toString("base64"),
  };
}
function bundle(files: ProjectBackupBundle["files"]): ProjectBackupBundle {
  return {
    schemaVersion: 1,
    kind: "cobun-project-backup",
    createdAt: new Date().toISOString(),
    sourceName: "legacy",
    files,
  };
}

it("materializes a legacy WAL bundle as one database before replacing an existing queue", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-legacy-wal-"));
  const target = join(root, ".cobun", path), source = join(root, "source.sqlite");
  try {
    mkdirSync(dirname(target), { recursive: true });
    const previous = new DatabaseSync(target);
    previous.exec("CREATE TABLE queue(item); INSERT INTO queue VALUES('target')");
    previous.close();
    const db = new DatabaseSync(source);
    try {
      db.exec(
        "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE queue(item); INSERT INTO queue(rowid,item) VALUES(47,'committed'); BEGIN; INSERT INTO queue VALUES('pending')",
      );
      const files = ["-wal", ""].map(suffix => file(path + suffix, readFileSync(source + suffix)));
      // The WAL index is disposable and locked by SQLite on Windows.
      // Supply stale bytes to prove recovery ignores the index and rebuilds it.
      files.push(file(path + "-shm", Buffer.from("stale index")));
      const result = restoreProjectBackup(root, bundle(files), { force: true });
      assert.deepEqual(result.restored, [path]);
      assert.deepEqual(result.excluded.sort(), [path + "-shm", path + "-wal"]);
      assert.equal(existsSync(target + "-wal"), false);
      assert.equal(existsSync(target + "-shm"), false);
      const restored = new DatabaseSync(target);
      try {
        assert.deepEqual(
          restored.prepare("SELECT rowid,item FROM queue").all().map(row => [row.rowid, row.item]),
          [[47, "committed"]],
        );
      } finally {
        restored.close();
      }
    } finally {
      db.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects an orphan session journal before touching project data, including with force", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-orphan-journal-"));
  try {
    const target = join(root, ".cobun", path);
    mkdirSync(dirname(target), { recursive: true });
    const previous = new DatabaseSync(target);
    previous.exec("CREATE TABLE original(id)");
    previous.close();
    const original = readFileSync(target);
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const files = [file("a.json", Buffer.from("{}")), file(path + suffix, Buffer.alloc(0))];
      assert.throws(
        () => restoreProjectBackup(root, bundle(files), { force: true }),
        /matching.*database/i,
      );
      assert.deepEqual(readFileSync(target), original);
      assert.equal(existsSync(target + suffix), false);
      assert.equal(existsSync(join(root, ".cobun", "a.json")), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rolls back a hot legacy rollback journal after uncommitted pages reach the main file", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-legacy-rollback-"));
  const source = join(root, "source.sqlite");
  try {
    const db = new DatabaseSync(source);
    try {
      db.exec(`PRAGMA page_size=1024; PRAGMA cache_size=4; PRAGMA journal_mode=DELETE;
        CREATE TABLE queue(id INTEGER PRIMARY KEY, label TEXT, padding BLOB);
        WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<80)
        INSERT INTO queue SELECT i,'saved',zeroblob(850) FROM ids;`);
      const committedBytes = readFileSync(source);
      db.exec("BEGIN IMMEDIATE; UPDATE queue SET label='later'");
      const dirtyBytes = readFileSync(source);
      assert.notDeepEqual(dirtyBytes, committedBytes);
      const journal = readFileSync(source + "-journal");
      assert.equal(journal.readUInt32BE(0), 0xd9d505f9);
      const result = restoreProjectBackup(
        root,
        bundle([file(path, dirtyBytes), file(path + "-journal", journal)]),
      );
      assert.deepEqual(result.restored, [path]);
      const target = join(root, ".cobun", path);
      assert.equal(existsSync(target + "-journal"), false);
      const restored = new DatabaseSync(target);
      try {
        assert.equal(
          restored.prepare("SELECT count(*) AS n FROM queue WHERE label='saved'").get()?.n,
          80,
        );
      } finally {
        restored.close();
      }
    } finally {
      db.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects corrupt main databases and WAL headers during inspection and before restoring", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-legacy-invalid-"));
  const source = join(root, "source.sqlite"), archive = join(root, "backup.json");
  try {
    const db = new DatabaseSync(source);
    try {
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE queue(id); INSERT INTO queue VALUES(1)");
      const main = file(path, readFileSync(source));
      const wal = readFileSync(source + "-wal");
      wal[24] ^= 1;
      for (const files of [
        [file(path, Buffer.from("damaged SQLite file"))],
        [main, file(path + "-wal", wal)],
        [main, file(path + "-wal", Buffer.from("invalid"))],
      ]) {
        const broken = bundle([file("a.json", Buffer.from("{}")), ...files]);
        writeProjectBackup(archive, broken);
        assert.throws(
          () => inspectProjectBackup(archive),
          /Could not validate or recover session database/,
        );
        assert.throws(
          () => restoreProjectBackup(root, broken),
          /Could not validate or recover session database/,
        );
        assert.equal(existsSync(join(root, ".cobun")), false);
      }
    } finally {
      db.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects equivalent Unicode filenames and file/directory conflicts before opening the destination", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-portable-path-"));
  try {
    for (
      const paths of [["notes/café", "notes/cafe\u0301"], ["résumé", "RE\u0301SUME\u0301/chapter"]]
    ) {
      assert.throws(
        () => restoreProjectBackup(root, bundle(paths.map(path => file(path, Buffer.from("ok"))))),
        /Duplicate backup path|also a file/,
      );
      assert.equal(existsSync(join(root, ".cobun")), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("preserves an opaque asset with a database-like basename outside session storage", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-legacy-asset-"));
  try {
    const asset = "skills/fixtures/receipts.sqlite", bytes = Buffer.from("sample data");
    restoreProjectBackup(root, bundle([file(asset, bytes)]));
    assert.deepEqual(readFileSync(join(root, ".cobun", asset)), bytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("honors the active writer when an old archive spells the session directory differently", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-legacy-case-"));
  try {
    const id = "sess_red-fox-123";
    const writer = new SessionStore(root, ".cobun/custom");
    writer.ownership.claimSession(id);
    try {
      assert.throws(
        () =>
          restoreProjectBackup(
            root,
            bundle([
              file("CUSTOM/" + id.toUpperCase() + "/history.jsonl", Buffer.from("old history")),
            ]),
            { force: true, sessionPath: ".cobun/custom" },
          ),
        /already open/,
      );
      assert.equal(
        existsSync(join(root, ".cobun", "CUSTOM", id.toUpperCase(), "history.jsonl")),
        false,
      );
    } finally {
      writer.ownership.releaseSession(id);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
