import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { sessionOwnershipDirectory, tryAcquireTurnGuards } from "./SessionWriterLocks.js";
import { syncParentDirectory } from "./SessionSnapshot.js";
import { tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { SessionIdSchema } from "../types.js";

/** The session already has a live writer, possibly in another process. */
export class SessionOwnershipError extends Error {
  constructor(public readonly sessionId: string) {
    super(
      `CoBun session ${sessionId} is already open for writing in another CoBun instance. Retry when that writer releases the session.`,
    );
    this.name = "SessionOwnershipError";
  }
}

interface SessionLock {
  release(): void;
  active: boolean;
  retainers: number;
}

/** Serializes writable Task sessions across processes on the local filesystem. */
export class SessionOwnership {
  private readonly sessionLocks = new Map<string, SessionLock>();

  constructor(private readonly sessionRoot: () => string) {}

  /** Claim one session for the lifetime of its writable Task runtime. */
  public claimSession(id: string): void {
    this.getOrAcquire(id).active = true;
  }

  /** Keep ownership until a background operation finishes, even after a session switch. */
  public retainSession(id: string): () => void {
    const lock = this.getOrAcquire(id);
    lock.retainers++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      lock.retainers--;
      this.releaseIfUnused(id, lock);
    };
  }

  private getOrAcquire(id: string): SessionLock {
    const sessionId = SessionIdSchema.parse(id);
    const current = this.sessionLocks.get(sessionId);
    if (current) return current;
    // Keep the lock outside the session directory so deleting session data cannot
    // unlink an active lock. SQLite releases the write lock when the process dies.
    const lockPath = join(this.directory(), `${sessionId}.sqlite`);
    const release = tryAcquireLocalWriterLock(lockPath);
    if (!release) throw new SessionOwnershipError(sessionId);
    const lock = { release, active: false, retainers: 0 };
    this.sessionLocks.set(sessionId, lock);
    return lock;
  }

  /** Private directory shared by writer locks and unpublished session data. */
  public directory(): string {
    return sessionOwnershipDirectory(this.sessionRoot());
  }

  /** Whether this store already holds the live writer lock. */
  public ownsSession(id: string): boolean {
    return this.sessionLocks.has(id);
  }

  /** Bind a long-lived journal to this exact lease, even if the same store later reacquires the ID. */
  public writerGuard(id: string): () => void {
    const lease = this.sessionLocks.get(id);
    if (!lease) throw Error("The operation requires session ownership.");
    return () => {
      if (this.sessionLocks.get(id) !== lease)
        throw Error("Session ownership changed. Discard this journal handle.");
    };
  }

  public releaseSession(id: string): void {
    const lock = this.sessionLocks.get(id);
    if (!lock) return;
    lock.active = false;
    this.releaseIfUnused(id, lock);
  }

  private releaseIfUnused(id: string, lock: SessionLock): void {
    if (lock.active || lock.retainers > 0) return;
    lock.release();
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

  /** Finish reclaiming sessions already removed from the public inventory by a prior process. */
  public reclaimDeletedSessions(): string[] {
    const owners = join(this.sessionRoot(), ".ownership"), deleted = join(owners, "deleting");
    for (const path of [owners, deleted]) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return [];
      if (!stat.isDirectory()) throw Error("Invalid session cleanup directory.");
    }
    const pending: string[] = [];
    for (const id of readdirSync(deleted)) {
      if (!SessionIdSchema.safeParse(id).success || this.ownsSession(id)) continue;
      try {
        this.withSessionOwnership(
          id,
          () => rmSync(join(deleted, id), { recursive: true, force: true }),
        );
      } catch (error) {
        if (!(error instanceof SessionOwnershipError)) pending.push(id);
      }
    }
    return pending;
  }

  /** Atomically retire a session after testing its final eligibility under both writer locks. */
  public deleteSessionDirectory(
    id: string,
    dir: string,
    eligible: () => boolean = () => true,
  ): boolean {
    const root = this.sessionRoot();
    if (resolve(dir) !== resolve(root, SessionIdSchema.parse(id)))
      throw Error("Invalid session deletion directory.");
    return this.withSessionOwnership(id, () => {
      const guards = tryAcquireTurnGuards(root, join(dir, "turns"));
      if (!guards) throw new SessionOwnershipError(id);
      const staging = join(root, ".ownership", "deleting"), retired = join(staging, id);
      try {
        if (!eligible() || !lstatSync(dir, { throwIfNoEntry: false })) return false;
        mkdirSync(staging, { recursive: true, mode: 0o700 });
        if (!lstatSync(staging).isDirectory()) throw Error("Invalid session cleanup directory.");
        rmSync(retired, { recursive: true, force: true });
        try {
          renameSync(dir, retired);
        } catch (error) {
          // On Windows the in-directory compatibility handle can veto the rename.
          // Keep the stable guard throughout the retry.
          const code = (error as NodeJS.ErrnoException).code;
          if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(code ?? ""))
            throw error;
          guards.releaseLegacy();
          renameSync(dir, retired);
        }
        syncParentDirectory(dir);
        syncParentDirectory(retired);
      } finally {
        guards.release();
      }
      try {
        rmSync(retired, { recursive: true, force: true });
      } catch { /* The rename committed the deletion. A later sweep retries physical cleanup. */ }
      return true;
    });
  }
}
