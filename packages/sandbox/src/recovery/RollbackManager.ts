import {
  closeSync,
  fchmodSync,
  linkSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { createHash, randomUUID } from "crypto";
import { dirname } from "path";
import { readBoundedRegularFileBuffer, resolveSafePath } from "@cobun-oven/shared";
import { Checkpoint, FileBackup } from "../types.js";

const ROLLBACK_FILE_MAX_BYTES = 16 * 1024 * 1024;

export interface RollbackResult {
  success: boolean;
  error?: string;
  restored: string[];
}

interface CurrentFileState {
  content: Buffer | null;
  mode?: number;
}

function sameState(a: CurrentFileState, b: CurrentFileState): boolean {
  return a.mode === b.mode
    && (a.content === null
      ? b.content === null
      : b.content !== null && a.content.equals(b.content));
}

export class RollbackManager {
  constructor(private cwd: string) {}

  /** Restore a checkpoint without allowing one filesystem failure to crash the caller. */
  public rollback(checkpoint: Checkpoint): RollbackResult {
    return this.rollbackMany([checkpoint]);
  }

  /**
   * Restore an ordered checkpoint sequence as one transaction. Every target
   * is validated and snapshotted before writes begin; an unexpected write
   * failure triggers best-effort compensation to the pre-rewind state.
   */
  public rollbackMany(checkpoints: Checkpoint[]): RollbackResult {
    const restored: string[] = [];
    const currentStates = new Map<string, CurrentFileState>();
    const expectedStates = new Map<string, CurrentFileState>();
    const skipped = new Set<FileBackup>();
    try {
      for (const checkpoint of checkpoints) {
        for (const backup of checkpoint.backups) {
          const safePath = resolveSafePath(this.cwd, backup.path);
          let previous = expectedStates.get(safePath);
          if (!previous) {
            previous = this.readState(backup.path);
            currentStates.set(safePath, previous);
          }
          if (backup.expectedHash === null) {
            // A patch interrupted before publication can leave an unchanged preimage.
            if (!checkpoint.patchGroup || !matchesOriginal(backup, previous)) {
              throw new Error(
                `Cannot verify the edit completed for ${backup.path}. Review the file before restoring it.`,
              );
            }
            skipped.add(backup);
          } else if (!matchesReceipt(backup, previous)) {
            throw new Error(
              `Newer changes in ${backup.path} would be overwritten. Review the file before restoring it.`,
            );
          }
          expectedStates.set(safePath, {
            content: backup.originalContent === null ? null : Buffer.from(backup.originalContent),
            mode: backup.originalMode ?? previous.mode,
          });
        }
      }
    } catch (error: unknown) {
      return {
        success: false,
        error: `Rollback preflight failed: ${toErrorMessage(error)}`,
        restored,
      };
    }

    expectedStates.clear();
    // Legacy receipts may omit mode or hash. Bind each write to what we saw
    // during preflight, or to our own last write for repeated targets.
    const applied = new Map<string, { path: string; state: CurrentFileState }>();
    try {
      for (const checkpoint of checkpoints) {
        for (const backup of checkpoint.backups) {
          const safePath = resolveSafePath(this.cwd, backup.path);
          const current = this.readState(backup.path);
          const expected = applied.get(safePath)?.state ?? currentStates.get(safePath);
          if (!expected || !sameState(current, expected))
            throw new Error(`File changed during rewind: ${backup.path}`);
          if (skipped.has(backup)) {
            if (!matchesOriginal(backup, current))
              throw new Error(`File changed during rewind: ${backup.path}`);
            continue;
          }
          if (!matchesReceipt(backup, current))
            throw new Error(`File changed during rewind: ${backup.path}`);
          const state = this.restoreContent(
            backup.path,
            backup.originalContent,
            backup.originalMode,
            current,
          );
          applied.set(safePath, { path: backup.path, state });
          restored.push(backup.path);
        }
      }
    } catch (error: unknown) {
      const compensationErrors: string[] = [];
      for (const [safePath, backup] of [...applied].reverse()) {
        const original = currentStates.get(safePath);
        if (!original) continue;
        try {
          const current = this.readState(backup.path);
          if (!sameState(backup.state, current))
            throw new Error("File changed after rewind wrote it.");
          this.restoreContent(backup.path, original.content, original.mode, current);
          applied.delete(safePath);
        } catch (compensationError: unknown) {
          compensationErrors.push(
            `${backup.path}: ${toErrorMessage(compensationError)}`,
          );
        }
      }
      const compensationDetail = compensationErrors.length === 0
        ? " Previous workspace state was restored."
        : ` Compensation was incomplete (${compensationErrors.join("; ")}).`;
      return {
        success: false,
        error: `Could not complete rewind: ${toErrorMessage(error)}.${compensationDetail}`,
        restored: [...applied.values()].map(item => item.path),
      };
    }

    return {
      success: true,
      restored,
    };
  }

  private readState(path: string): CurrentFileState {
    const safePath = resolveSafePath(this.cwd, path);
    const content = readBoundedRegularFileBuffer(safePath, ROLLBACK_FILE_MAX_BYTES);
    if (content === undefined) return { content: null };
    return { content, mode: lstatSync(safePath).mode & 0o777 };
  }

  private restoreContent(
    path: string,
    content: string | Buffer | null,
    mode: number | undefined,
    expected: CurrentFileState,
  ): CurrentFileState {
    const safePath = resolveSafePath(this.cwd, path);
    const checkCurrent = () => {
      if (!sameState(this.readState(path), expected)) {
        throw new Error(`File changed during rewind: ${path}`);
      }
    };
    if (content === null) {
      checkCurrent();
      if (expected.content !== null) {
        unlinkSync(safePath);
        this.fsyncParentDirectory(dirname(safePath));
      }
      return { content: null };
    }

    mkdirSync(dirname(safePath), { recursive: true });
    const temporaryPath = safePath + ".cobun-rollback-" + randomUUID() + ".tmp";
    let descriptor: number | undefined;
    try {
      const restoreMode = mode ?? expected.mode;
      descriptor = openSync(temporaryPath, "wx", restoreMode ?? 0o666);
      const bytes = typeof content === "string" ? Buffer.from(content) : content;
      writeFileSync(descriptor, bytes);
      if (restoreMode !== undefined) fchmodSync(descriptor, restoreMode);
      const written = { content: bytes, mode: fstatSync(descriptor).mode & 0o777 };
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      checkCurrent();
      if (expected.content === null) linkSync(temporaryPath, safePath);
      else renameSync(temporaryPath, safePath);
      this.fsyncParentDirectory(dirname(safePath));
      return written;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(temporaryPath, { force: true });
    }
  }

  private fsyncParentDirectory(directory: string): void {
    let descriptor: number | undefined;
    try {
      descriptor = openSync(directory, "r");
      fsyncSync(descriptor);
    } catch {
      // Some Windows filesystems do not allow directory handles to be fsynced.
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  }
}

function matchesOriginal(backup: FileBackup, state: CurrentFileState): boolean {
  if (backup.originalContent === null) return state.content === null;
  return !!state.content?.equals(Buffer.from(backup.originalContent))
    && (backup.originalMode === undefined || backup.originalMode === state.mode);
}

function matchesReceipt(backup: FileBackup, state: CurrentFileState): boolean {
  if (backup.expectedHash === undefined) return true;
  if (state.content === null) return backup.expectedHash === "absent";
  return (backup.expectedMode === undefined || state.mode === backup.expectedMode)
    && createHash("sha256").update(state.content).digest("hex") === backup.expectedHash;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
