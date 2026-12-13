import { existsSync, closeSync, lstatSync, openSync } from "node:fs";
import { join, toNamespacedPath } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Bound database handles resolve their directory again on use, including after a session switch. */
export interface SessionDatabaseAccess {
  readonly directory: string;
  write<T>(operation: () => T): T;
}

/** Standalone journals can also operate in a directory exclusively managed by the caller. */
export function databaseAccess(location: string | SessionDatabaseAccess): SessionDatabaseAccess {
  return typeof location === "string"
    ? { directory: location, write: operation => operation() }
    : location;
}

/** Recognize SQLite writer contention, including extended SQLITE_BUSY result codes. */
export function isSessionDatabaseBusy(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR"
    && "errcode" in error && typeof error.errcode === "number" && (error.errcode & 255) === 5;
}

/** Refuse linked databases and journal sidecars in an already verified session directory. */
export function checkedDatabasePath(
  directory: string,
  name:
    | "writer.sqlite"
    | "receipts.sqlite"
    | "input-queue.sqlite"
    | "background-tasks.sqlite"
    | "instruction-changes.sqlite",
) {
  const parent = lstatSync(directory, { throwIfNoEntry: false });
  if (parent && !parent.isDirectory()) throw Error("Invalid session database directory.");
  const file = join(directory, name);
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const path = file + suffix;
    let stat = lstatSync(path, { throwIfNoEntry: false });
    // A concurrent SQLite commit can unlink a sidecar during lstat on macOS.
    // Recheck the current directory entry, rejecting any replacement link.
    if (suffix && stat?.isFile() && stat.nlink === 0)
      stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("Invalid session database file.");
  }
  return file;
}

/** Open without creating storage on a lookup, allowing recovery of a previously interrupted write. */
export function openSessionDatabase(
  directory: string,
  name:
    | "receipts.sqlite"
    | "input-queue.sqlite"
    | "background-tasks.sqlite"
    | "instruction-changes.sqlite",
  create: boolean,
) {
  const file = checkedDatabasePath(directory, name);
  if (!create && !existsSync(file)) return undefined;
  if (create) {
    try {
      closeSync(openSync(file, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const db = new DatabaseSync(toNamespacedPath(file));
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Own a single synchronous SQLite snapshot or writer reservation, including failed commits. */
export function sessionTransaction<T>(
  db: DatabaseSync,
  mode: "read" | "write",
  operation: () => T,
): T {
  db.exec(mode === "write" ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const value = operation();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/** The database must have exactly one binding, even when opened from a legacy directory. */
export function matchesSessionBinding(db: DatabaseSync, expected: string): boolean {
  const rows = db.prepare("SELECT session FROM binding LIMIT 2").all();
  return rows.length === 1 && rows[0].session === expected;
}
