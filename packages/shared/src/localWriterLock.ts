import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dataPath } from "./dataPaths.js";
import { ensurePrivateDirectory } from "./privateStorage.js";
import { join, toNamespacedPath } from "node:path";
import { closeSync, constants, lstatSync, realpathSync, openSync } from "node:fs";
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

/** Place coordination files outside the checkout. Aliases of one directory share a lock. */
export function localWriterPath(scope: "workspace-writers" | "runtime-state", cwd: string): string {
  const root = realpathSync.native(cwd);
  const key = createHash("sha256").update(process.platform === "win32" ? root.toLowerCase() : root)
    .digest("hex");
  const directory = dataPath(homedir(), scope);
  if (lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error("Invalid workspace lock directory.");
  ensurePrivateDirectory(directory);
  return join(directory, key + ".sqlite");
}

class StateBusy extends Error {}

/** Only retry a failed acquisition. An exception after admission must never replay a write. */
export async function retryLocalStateWrite<T>(write: () => T, signal?: AbortSignal): Promise<T> {
  const deadline = performance.now() + 500;
  let backoff = 5;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return write();
    } catch (error) {
      if (!(error instanceof StateBusy) || performance.now() >= deadline) throw error;
      await delay(backoff, undefined, { signal });
      backoff = Math.min(50, backoff * 2);
    }
  }
}

/** Serialize short synchronous read/merge/replace operations independently of long-running edits. */
export function withLocalStateWrite<T>(cwd: string, write: () => T): T {
  return withLocalFileWrite(localWriterPath("runtime-state", cwd), write);
}

/** Protect the entire read/modify/replace cycle using a sibling lock in private storage. */
export function withLocalFileWrite<T>(lockPath: string, write: () => T): T {
  const release = tryAcquireLocalWriterLock(lockPath);
  if (!release) throw new StateBusy("Another process is saving preferences. Try again.");
  try {
    return write();
  } finally {
    release();
  }
}
