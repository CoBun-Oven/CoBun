import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readdirSync, rmSync } from "node:fs";
import { join, toNamespacedPath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { dataPath } from "./dataPaths.js";
import { resolveSafePath } from "./paths.js";
import { ensurePrivateDirectory } from "./privateStorage.js";
import { tryAcquireLocalWriterLock } from "./localWriterLock.js";

const commandName = /^cmd_[a-f0-9]{32}\.sqlite$/;
const stopping = "A command from a previous CoBun process is still stopping in this workspace.";

function validateDatabase(file: string) {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1))
      throw Error("Invalid workspace command guard.");
  }
}

// Only used if both the command owner and its independent guardian disappeared.
// Inspect the recorded process group without sending a termination signal to a reused PID.
function groupHasRetired(pid: number): boolean {
  if (process.platform === "win32") return false;
  try {
    process.kill(-pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  }
  try {
    const rows = execFileSync("/bin/ps", ["-A", "-o", "pgid=,stat="], {
      windowsHide: true,
      env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
      timeout: 1000,
      maxBuffer: 4 * 1024 * 1024,
      encoding: "utf8",
    });
    return rows.trim().split("\n").every(row => {
      const [group, status] = row.trim().split(/\s+/);
      return group !== String(pid) || status?.startsWith("Z");
    });
  } catch {
    return false;
  }
}

/** Cross-package contract for command admission and crash recovery. */
export interface WorkspaceCommandAdmission {
  wait(signal?: AbortSignal): Promise<void>;
  assertReady(): void;
  reserve(): { file: string; release(): void };
}

class RegistryBusy extends Error {}

/** Serialize recovery probes and new launches, without holding the registry lock during a wait. */
export class WorkspaceCommandFence implements WorkspaceCommandAdmission {
  constructor(private readonly workspaceRoot: string) {}

  private directory(): string {
    const state = resolveSafePath(this.workspaceRoot, dataPath("."));
    const dir = join(state, "command-owners");
    for (const path of [state, dir]) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw Error("Invalid workspace command directory.");
    }
    return dir;
  }

  private locked<T>(dir: string, action: () => T, timeout = 1000): T {
    const release = tryAcquireLocalWriterLock(join(dir, "registry.sqlite"), timeout);
    if (!release) throw new RegistryBusy("Workspace command registration is busy.");
    try {
      return action();
    } finally {
      release();
    }
  }

  private clearIfOrphan(file: string): boolean {
    validateDatabase(file);
    // Only the launching process owns this lock. Concurrent probes are serialized
    // by the registry so another probe cannot be mistaken for a live owner.
    const ownerFile = file + ".owner";
    const release = tryAcquireLocalWriterLock(ownerFile);
    if (!release) return true;

    try {
      const db = new DatabaseSync(toNamespacedPath(file));
      try {
        db.exec("PRAGMA trusted_schema=OFF; BEGIN EXCLUSIVE");
        if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "delete")
          throw Error("Invalid workspace command guard journal mode.");
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='command'").get()) {
          const row = db.prepare("SELECT groupId,retired FROM command").get();
          if (row && row.retired !== 1 && row.groupId !== null) {
            if (
              typeof row.groupId !== "number" || !Number.isSafeInteger(row.groupId)
              || row.groupId <= 0 || !groupHasRetired(row.groupId)
            ) return false;
          }
          // A host delayed before commissioning must see revocation even if it
          // had already opened this inode before its path is removed.
          db.exec("DELETE FROM command");
        }
        db.exec("COMMIT");
      } catch (error) {
        if ((error as { errcode?: number }).errcode === 5) return false;
        throw error;
      } finally {
        db.close();
      }
    } finally {
      release();
    }
    try {
      rmSync(file, { force: true });
    } catch (error) {
      // Revocation is committed. Windows can still hold the file open until
      // the guardian closes its connection. The next admission retries removal.
      if (
        process.platform === "win32"
        && ["EPERM", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")
      ) return true;
      throw error;
    }
    rmSync(ownerFile, { force: true });
    return true;
  }

  private ready(dir: string): boolean {
    for (const entry of readdirSync(dir)) {
      if (commandName.test(entry) && !this.clearIfOrphan(join(dir, entry))) return false;
    }
    return true;
  }

  /** Synchronous entry points can reject a write while a previous owner is draining. */
  public assertReady(): void {
    if (!this.isReady()) throw Error(stopping);
  }

  private isReady(): boolean {
    const dir = this.directory();
    if (!existsSync(dir)) return true;
    try {
      return this.locked(dir, () => this.ready(dir), 0);
    } catch (error) {
      if (error instanceof RegistryBusy) return false;
      throw error;
    }
  }

  /** Wait abortably before executing user work, leaving session reads available. */
  public async wait(signal?: AbortSignal): Promise<void> {
    const deadline = performance.now() + 35000;
    for (;;) {
      signal?.throwIfAborted();
      if (this.isReady()) return;
      if (performance.now() >= deadline) throw Error(stopping + " Cleanup has not been confirmed.");
      await delay(50, undefined, { signal });
    }
  }

  /** Acquire the launcher's OS lock before publishing any executable work to a guardian. */
  public reserve(): { file: string; release(): void } {
    const dir = this.directory();
    ensurePrivateDirectory(dir);
    return this.locked(dir, () => {
      if (!this.ready(dir)) throw Error(stopping);
      const file = join(dir, "cmd_" + randomUUID().replaceAll("-", "") + ".sqlite");
      closeSync(openSync(file, "wx", 0o600));
      const owner = tryAcquireLocalWriterLock(file + ".owner");
      if (!owner) throw Error("Could not register workspace command owner.");
      try {
        const db = new DatabaseSync(toNamespacedPath(file));
        try {
          db.exec(
            "BEGIN; CREATE TABLE command (groupId INTEGER, retired INTEGER NOT NULL); INSERT INTO command VALUES(NULL,0); COMMIT",
          );
        } finally {
          db.close();
        }
      } catch (error) {
        owner();
        throw error;
      }
      return {
        file,
        release: () => {
          owner();
          // Another process may already have reaped the record. Cleanup is retried
          // by every admission if the registry is temporarily unavailable.
          try {
            this.locked(dir, () => {
              if (existsSync(file)) this.clearIfOrphan(file);
            }, 0);
          } catch {
            // Release is final. The next admission rechecks the guard before writing.
          }
        },
      };
    });
  }
}
