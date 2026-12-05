import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const SQLITE_BUSY = 5;

/** Lock a dedicated file in a private directory until release or process exit. */
export function tryAcquireLocalWriterLock(lockPath: string): (() => void) | undefined {
  // Closing a raw descriptor for an existing SQLite file can release another
  // connection's POSIX fcntl locks in the same process. Only precreate new files.
  try {
    closeSync(openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600));
  } catch (error: unknown) {
    if (
      typeof error !== "object" || error === null || !("code" in error) || error.code !== "EEXIST"
    ) {
      throw error;
    }
  }
  if (!lstatSync(lockPath).isFile()) throw new Error("Invalid CoBun ownership file.");

  const lock = new DatabaseSync(lockPath);
  try {
    lock.exec("BEGIN IMMEDIATE");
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
