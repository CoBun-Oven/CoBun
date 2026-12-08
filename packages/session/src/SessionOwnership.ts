import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDirectory } from "@cobun-oven/shared";
import { tryAcquireLocalWriterLock } from "./localWriterLock.js";
import { SessionIdSchema } from "./types.js";

/** The session already has a live writer, possibly in another process. */
export class SessionOwnershipError extends Error {
  constructor(public readonly sessionId: string) {
    super(
      `CoBun session ${sessionId} is already open in another Task instance. Close that session before resuming it.`,
    );
    this.name = "SessionOwnershipError";
  }
}

/** Serializes writable Task sessions across processes on the local filesystem. */
export class SessionOwnership {
  private readonly sessionLocks = new Map<string, () => void>();

  constructor(private readonly sessionRoot: () => string) {}

  /** Claim one session for the lifetime of its writable Task runtime. */
  public claimSession(id: string): void {
    const sessionId = SessionIdSchema.parse(id);
    if (this.sessionLocks.has(sessionId)) return;
    // Keep the lock outside the session directory so deleting session data cannot
    // unlink an active lock. SQLite releases the write lock when the process dies.
    const lockRoot = join(this.sessionRoot(), ".ownership");
    ensurePrivateDirectory(lockRoot);
    const lockPath = join(lockRoot, `${sessionId}.sqlite`);
    const release = tryAcquireLocalWriterLock(lockPath);
    if (!release) throw new SessionOwnershipError(sessionId);
    this.sessionLocks.set(sessionId, release);
  }

  public releaseSession(id: string): void {
    const release = this.sessionLocks.get(id);
    if (!release) return;
    release();
    this.sessionLocks.delete(id);
  }

  /** Apply a short mutation under the same ownership used by Task sessions. */
  public withSessionOwnership<T>(id: string, operation: () => T): T {
    if (this.sessionLocks.has(id)) return operation();
    this.claimSession(id);
    try {
      return operation();
    } finally {
      this.releaseSession(id);
    }
  }

  /** Delete a session directory under lock and remove its `.ownership` lock files. */
  public deleteSessionDirectory(id: string, dir: string): void {
    if (existsSync(dir)) {
      this.withSessionOwnership(id, () => rmSync(dir, { recursive: true, force: true }));
    }
    this.deleteLockFiles(id);
  }

  /** Remove stale lock files left behind after a session directory is deleted. */
  public deleteLockFiles(id: string): void {
    const sessionId = SessionIdSchema.parse(id);
    const lockBase = join(this.sessionRoot(), ".ownership", `${sessionId}.sqlite`);
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        rmSync(`${lockBase}${suffix}`, { force: true });
      } catch {
        // Lock cleanup is best-effort after session removal.
      }
    }
  }
}
