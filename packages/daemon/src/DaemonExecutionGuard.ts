import { toNamespacedPath } from "node:path";
import { closeSync, lstatSync, openSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/** Read-only ticket for a managed child to join one execution generation. */
export interface DaemonExecutionTicket {
  file: string;
  generation: string;
}

function openGuard(file: string): DatabaseSync {
  try {
    closeSync(openSync(file, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("Invalid execution guard.");
  }
  const db = new DatabaseSync(toNamespacedPath(file));
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function exclusive(db: DatabaseSync): boolean {
  try {
    db.exec("BEGIN EXCLUSIVE");
    if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "delete")
      throw Error("Unexpected execution guard journal mode.");
    return true;
  } catch (error) {
    if ((error as { errcode?: number }).errcode === 5) return false;
    throw error;
  }
}

/** Publish a generation only after all previous holders have exited. Caller holds the store transition lock. */
export function reserveExecution(file: string) {
  const db = openGuard(file);
  let retained = false;
  try {
    if (!exclusive(db)) return undefined;
    const generation = randomUUID();
    db.exec(
      "CREATE TABLE IF NOT EXISTS execution(id INTEGER PRIMARY KEY CHECK(id=1), generation TEXT NOT NULL)",
    );
    db.prepare("INSERT OR REPLACE INTO execution VALUES(1,?)").run(generation);
    db.exec("COMMIT; BEGIN");
    // Establish a shared reader before releasing the transition lock to another scheduler.
    db.prepare("SELECT generation FROM execution WHERE id=1").get();
    retained = true;
    return { ticket: { file, generation }, release: () => db.close() };
  } finally {
    if (!retained) db.close();
  }
}

/** Reap only an unused guard for a deleted task while its record namespace is locked. */
export function removeIdleExecutionGuard(file: string): void {
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  try {
    const db = openGuard(file);
    try {
      if (!exclusive(db)) return;
    } finally {
      db.close();
    }
    rmSync(file, { force: true });
  } catch {
    // The task record is gone. Leave damaged or busy storage for maintenance;
    // unrelated tasks must remain available.
  }
}
