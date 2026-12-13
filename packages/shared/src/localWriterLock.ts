import { toNamespacedPath } from "node:path";
import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const SQLITE_BUSY = 5;

/** Lock a dedicated file in a private directory until release or process exit. */
export function tryAcquireLocalWriterLock(
  lockPath: string,
  timeoutMs = 0,
): (() => void) | undefined {
  return tryAcquireLocalLock(lockPath, "write", timeoutMs);
}

/**
 * Readers can coexist with each other and with an ordinary writer. An exclusive
 * writer prevents observations until it releases the guard or its process exits.
 * A reader requires an existing guard and never creates one.
 */
export function tryAcquireLocalLock(
  lockPath: string,
  mode: "read" | "write" | "exclusive",
  timeoutMs = 0,
): (() => void) | undefined {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 30_000)
    throw Error("Invalid CoBun ownership timeout.");
  // Closing a raw descriptor for an existing SQLite file can release another
  // connection's POSIX fcntl locks in the same process. Only precreate new files.
  if (mode !== "read") {
    try {
      closeSync(
        openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600),
      );
    } catch (error: unknown) {
      if (
        typeof error !== "object" || error === null || !("code" in error) || error.code !== "EEXIST"
      ) {
        throw error;
      }
    }
  }
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const stat = lstatSync(lockPath + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("Invalid CoBun ownership file.");
  }

  const lock = new DatabaseSync(toNamespacedPath(lockPath), { readOnly: mode === "read" });
  try {
    if (timeoutMs) lock.exec("PRAGMA busy_timeout=" + timeoutMs);
    if (mode === "read") {
      lock.exec("BEGIN");
      // A deferred transaction takes its shared lock on the first database read.
      lock.prepare("PRAGMA schema_version").get();
    } else if (mode === "exclusive") {
      lock.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
    } else {
      lock.exec("BEGIN IMMEDIATE");
    }
  } catch (error: unknown) {
    lock.close();
    if (
      typeof error === "object" && error !== null && "errcode" in error
      && error.errcode === SQLITE_BUSY
    ) {
      return undefined;
    }
    throw error;
  }

  let released = false;
  return () => {
    if (released) return;
    lock.close();
    released = true;
  };
}
