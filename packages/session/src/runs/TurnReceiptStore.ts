import {
  sessionTransaction,
  matchesSessionBinding,
  isSessionDatabaseBusy,
  openSessionDatabase,
} from "../storage/SessionDatabase.js";
import { tryAcquireTurnWriter } from "../storage/SessionWriterLocks.js";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { resolveSafePath, sanitizeExternalErrorMessage } from "@cobun-oven/shared";
import { SessionIdSchema } from "../types.js";

export const TurnIdSchema = z.string().trim().min(8).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const FinishedStatus = z.enum(["completed", "failed", "aborted", "interrupted"]);
type FinishedStatus = z.infer<typeof FinishedStatus>;
const StoredTurn = z.object({
  turnId: TurnIdSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(["running", ...FinishedStatus.options]),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  message: z.string().max(2000).optional(),
});
export type TurnReceipt = Omit<z.infer<typeof StoredTurn>, "fingerprint">;
type Claim =
  | {
    kind: "accepted";
    receipt: TurnReceipt;
    finish(status: FinishedStatus, message?: string): void;
    finishWhenReady(status: FinishedStatus, message?: string): Promise<void>;
  }
  | { kind: "replay"; receipt: TurnReceipt }
  | { kind: "busy" }
  | { kind: "conflict" };

function receipt(row: z.infer<typeof StoredTurn>): TurnReceipt {
  const { turnId, status, startedAt, finishedAt } = row;
  return {
    turnId,
    status,
    startedAt,
    finishedAt,
    ...(row.message ? { message: row.message } : {}),
  };
}

function select(db: DatabaseSync, id?: string) {
  const row = id === undefined
    ? db.prepare("SELECT * FROM turns ORDER BY rowid DESC LIMIT 1").get()
    : db.prepare("SELECT * FROM turns WHERE turnId = ?").get(TurnIdSchema.parse(id));
  if (!row) return undefined;
  // Older databases have only the admission table and are readable without migration.
  if (
    row.status === "failed"
    && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='turn_failures'").get()
  ) {
    const detail = db.prepare("SELECT message FROM turn_failures WHERE turnId=?").get(row.turnId);
    if (typeof detail?.message === "string")
      row.message = sanitizeExternalErrorMessage(detail.message);
  }
  return StoredTurn.parse(row);
}

/** Version zero is the original unbound format. Bind it only on an admitted write. */
function validateBinding(db: DatabaseSync, binding: string): boolean {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version === 0 && !db.prepare("SELECT 1 FROM sqlite_master WHERE name='binding'").get())
    return false;
  if (version !== 1 || !matchesSessionBinding(db, binding))
    throw Error("Invalid turn receipt database identity or version.");
  return true;
}

function turnFinalizer(
  db: DatabaseSync,
  turnId: string,
  fingerprint: string,
  binding: string,
  release: () => void,
) {
  let started = false;
  let pending: Promise<void> | undefined;

  function close() {
    try {
      db.close();
    } finally {
      release();
    }
  }

  function commit(status: FinishedStatus, message: string | undefined, finishedAt: string) {
    sessionTransaction(db, "write", () => {
      if (!validateBinding(db, binding)) throw Error("Missing turn receipt binding.");
      if (status === "failed" && message)
        db.prepare("INSERT INTO turn_failures(turnId,message) VALUES(?,?)")
          .run(turnId, sanitizeExternalErrorMessage(message));
      const result = db.prepare(
        "UPDATE turns SET status=?,finishedAt=? WHERE turnId=? AND fingerprint=? AND status='running'",
      ).run(
        FinishedStatus.parse(status),
        finishedAt,
        turnId,
        fingerprint,
      );
      if (result.changes !== 1) throw Error("The turn no longer owns its running receipt.");
    });
  }

  async function retryCommit(status: FinishedStatus, message?: string) {
    const finishedAt = new Date().toISOString();
    const deadline = performance.now() + 5000;
    try {
      // Yield between attempts so that readers in this process can finish.
      for (let wait = 10;; wait = Math.min(250, wait * 2)) {
        try {
          commit(status, message, finishedAt);
          return;
        } catch (error) {
          if (!isSessionDatabaseBusy(error) || performance.now() >= deadline) throw error;
          await delay(wait);
        }
      }
    } finally {
      close();
    }
  }

  return {
    finish(status: FinishedStatus, message?: string) {
      if (started) return;
      started = true;
      try {
        db.exec("PRAGMA busy_timeout=1000");
        commit(status, message, new Date().toISOString());
      } finally {
        close();
      }
    },
    async finishWhenReady(status: FinishedStatus, message?: string) {
      if (!started) {
        started = true;
        pending = retryCommit(status, message);
      }
      await pending;
    },
  };
}

/** Durable admission and outcome for a single session. No prompt or attachment contents are stored. */
export class TurnReceiptStore {
  constructor(
    private readonly cwd: string,
    private readonly sessionRoot: string,
    private readonly sessionId: string,
  ) {}

  private get binding(): string {
    return createHash("sha256").update(this.sessionId).digest("hex");
  }

  private directory(): string {
    const id = SessionIdSchema.safeParse(this.sessionId);
    // Embedders may supply an opaque session ID or have no session manager.
    const scope = id.success
      ? id.data
      : join(".hosts", createHash("sha256").update(this.sessionId).digest("hex"));
    const root = resolveSafePath(this.cwd, this.sessionRoot);
    if (root === resolve(this.cwd)) throw Error("Invalid session storage root.");
    const directory = resolveSafePath(this.cwd, join(root, scope, "turns"));
    let ancestor = this.cwd;
    for (const segment of relative(this.cwd, directory).split(sep)) {
      ancestor = join(ancestor, segment);
      const stat = lstatSync(ancestor, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw Error("Invalid turn receipt directory.");
    }
    return directory;
  }

  private database(directory: string, create: boolean): DatabaseSync | undefined {
    const db = openSessionDatabase(directory, "receipts.sqlite", create);
    if (!db) return undefined;
    try {
      db.exec("PRAGMA busy_timeout=0");
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private read(db: DatabaseSync, id?: string) {
    return sessionTransaction(db, "read", () => {
      const bound = validateBinding(db, this.binding);
      // A concurrent first admission can have created the file but not its schema yet.
      if (
        !bound
        && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='turns'").get()
      )
        return undefined;
      return select(db, id);
    });
  }

  private recover(db: DatabaseSync): void {
    db.prepare("UPDATE turns SET status='interrupted', finishedAt=? WHERE status='running'").run(
      new Date().toISOString(),
    );
  }

  /** Look up an outcome. A running receipt is interrupted only after proving the writer is gone. */
  public lookup(id?: string): TurnReceipt | undefined {
    if (!lstatSync(this.cwd, { throwIfNoEntry: false })) return undefined;
    const directory = this.directory();
    const db = this.database(directory, false);
    if (!db) return undefined;
    try {
      let row = this.read(db, id);
      if (row?.status === "running") {
        const release = tryAcquireTurnWriter(
          resolveSafePath(this.cwd, this.sessionRoot),
          directory,
        );
        if (release) {
          try {
            this.recover(db);
            row = select(db, id);
          } finally {
            release();
          }
        }
      }
      return row && receipt(row);
    } finally {
      db.close();
    }
  }

  /** Exclude new turns and restores while an idle operation updates the same session. */
  public tryReserveMaintenance(): (() => void) | undefined {
    const directory = this.directory();
    return tryAcquireTurnWriter(resolveSafePath(this.cwd, this.sessionRoot), directory, true);
  }

  /** Claim before dispatch. Validate transient prerequisites only when admitting a new request. */
  public claim(id: string, fingerprint: string, admit: () => boolean): Claim {
    const turnId = TurnIdSchema.parse(id);
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw Error("Invalid turn fingerprint.");
    const directory = this.directory();
    const release = tryAcquireTurnWriter(
      resolveSafePath(this.cwd, this.sessionRoot),
      directory,
      true,
    );
    const db = (() => {
      try {
        return this.database(directory, Boolean(release));
      } catch (error) {
        release?.();
        throw error;
      }
    })();
    if (!db) {
      release?.();
      return { kind: "busy" };
    }
    let handedOff = false;
    try {
      let existing = this.read(db, turnId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) return { kind: "conflict" };
        if (existing.status === "running" && release) {
          this.recover(db);
          existing = select(db, turnId)!;
        }
        return { kind: "replay", receipt: receipt(existing) };
      }
      if (!release) return { kind: "busy" };
      const startedAt = sessionTransaction(db, "write", () => {
        const bound = validateBinding(db, this.binding);
        if (!admit()) return undefined;
        if (!bound) {
          db.exec("CREATE TABLE binding(session TEXT NOT NULL); PRAGMA user_version=1");
          db.prepare("INSERT INTO binding VALUES(?)").run(this.binding);
        }
        db.exec(`CREATE TABLE IF NOT EXISTS turns (
        turnId TEXT PRIMARY KEY NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL,
        startedAt TEXT NOT NULL, finishedAt TEXT
      ); CREATE UNIQUE INDEX IF NOT EXISTS running_turn ON turns(status) WHERE status='running';
        CREATE TABLE IF NOT EXISTS turn_failures (turnId TEXT PRIMARY KEY NOT NULL, message TEXT NOT NULL)`);
        this.recover(db);
        const startedAt = new Date().toISOString();
        db.prepare("INSERT INTO turns VALUES(?, ?, 'running', ?, NULL)").run(
          turnId,
          fingerprint,
          startedAt,
        );
        return startedAt;
      });
      if (!startedAt) return { kind: "busy" };
      handedOff = true;
      return {
        kind: "accepted",
        receipt: { turnId, startedAt, status: "running", finishedAt: null },
        ...turnFinalizer(db, turnId, fingerprint, this.binding, release),
      };
    } finally {
      if (!handedOff) {
        try {
          db.close();
        } finally {
          release?.();
        }
      }
    }
  }
}
