import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { mediaPath, jobToken, redactSecrets } from "@cobun-oven/shared";
import type { SessionStorage } from "../storage/SessionStorage.js";
import {
  matchesSessionBinding,
  openSessionDatabase,
  sessionTransaction,
} from "../storage/SessionDatabase.js";

const pathSchema = mediaPath.refine(value => redactSecrets(value) === value);
const entry = z.object({ path: pathSchema, receipt: z.union([jobToken, z.uuid()]) });

// Conservatively reserve a single spelling on platforms where two names
// commonly refer to the same file. Receipt and settlement remain exact.
function checkDestinationAliases(db: DatabaseSync, path: string): void {
  if (process.platform !== "darwin" && process.platform !== "win32") return;
  const key = path.normalize("NFC").toLowerCase();
  for (const row of db.prepare("SELECT path FROM jobs LIMIT 256").iterate()) {
    if (pathSchema.parse(row.path).normalize("NFC").toLowerCase() === key)
      throw Error("Media request already reserved.");
  }
}

function checkJournal(db: DatabaseSync, id: string, create: boolean) {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version === 0) {
    if (!create) return false;
    db.exec(
      "CREATE TABLE binding(session TEXT NOT NULL) STRICT; CREATE TABLE jobs(path TEXT PRIMARY KEY,receipt TEXT NOT NULL) STRICT; PRAGMA user_version=1",
    );
    db.prepare("INSERT INTO binding VALUES (?)").run(id);
  } else if (version !== 1 || !matchesSessionBinding(db, id)) {
    throw Error("Invalid media journal identity or version.");
  }
  return true;
}

/** Local intent and provider receipts stay outside transcripts and exported traces. */
export class MediaJobs {
  constructor(private readonly storage: SessionStorage) {}
  private access<T>(id: string, run: (db: DatabaseSync) => T) {
    return this.storage.write(id, dir => {
      const db = openSessionDatabase(dir, "media-jobs.sqlite", true)!;
      try {
        return sessionTransaction(db, "write", () => {
          checkJournal(db, id, true);
          return run(db);
        });
      } finally {
        db.close();
      }
    });
  }

  /** A reservation without a remote ID is uncertain, never authorization to re-submit. */
  list(id: string) {
    const db = openSessionDatabase(this.storage.directory(id), "media-jobs.sqlite", false);
    if (!db) return [];
    try {
      return sessionTransaction(db, "read", () => {
        if (!checkJournal(db, id, false)) return [];
        const rows = db.prepare("SELECT path,receipt FROM jobs ORDER BY rowid LIMIT 257").all();
        if (rows.length > 256) throw Error("Invalid media job count.");
        return rows.map(row => {
          const item = entry.parse(row);
          return { path: item.path, job: jobToken.safeParse(item.receipt).data };
        });
      });
    } finally {
      db.close();
    }
  }

  /** Only the holder of the current intent or matching job can advance a path. */
  bind(id: string) {
    return {
      reserve: (path: string) => this.access(id, db => {
        const token = randomUUID();
        if (db.prepare("SELECT 1 FROM jobs LIMIT 1 OFFSET 255").get())
          throw Error("Too many pending media jobs.");
        const destination = pathSchema.parse(path);
        checkDestinationAliases(db, destination);
        const result = db.prepare("INSERT OR IGNORE INTO jobs VALUES(?,?)").run(destination, token);
        if (!result.changes) throw Error("Media request already reserved.");
        return token;
      }),
      settle: (path: string, expected: string, job?: string) => this.access(id, db => {
        const args = [pathSchema.parse(path), entry.shape.receipt.parse(expected)];
        const result = job
          ? db.prepare("UPDATE jobs SET receipt=? WHERE path=? AND receipt=?").run(
            jobToken.parse(job),
            ...args,
          )
          : db.prepare("DELETE FROM jobs WHERE path=? AND receipt=?").run(...args);
        if (job && !result.changes) throw Error("Media job changed.");
      }),
    };
  }
}
