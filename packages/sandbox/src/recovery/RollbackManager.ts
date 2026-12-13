import {
  closeSync,
  fchmodSync,
  linkSync,
  fsyncSync,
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

    const applied = new Map<string, FileBackup>();
    try {
      for (const checkpoint of checkpoints) {
        for (const backup of checkpoint.backups) {
          const safePath = resolveSafePath(this.cwd, backup.path);
          const current = this.readState(backup.path);
          if (skipped.has(backup)) {
            if (!matchesOriginal(backup, current))
              throw new Error(`File changed during rewind: ${backup.path}`);
            continue;
          }
          if (!matchesReceipt(backup, current))
            throw new Error(`File changed during rewind: ${backup.path}`);
          this.restoreContent(backup.path, backup.originalContent, backup.originalMode, current);
          applied.set(safePath, backup);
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
          if (!matchesOriginal(backup, current))
            throw new Error("File changed after rewind wrote it.");
          this.restoreContent(backup.path, original.content, original.mode, current);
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
        restored,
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
  ): void {
    const safePath = resolveSafePath(this.cwd, path);
    const checkCurrent = () => {
      const current = this.readState(path);
      if (
        current.mode !== expected.mode || !(current.content === null
          ? expected.content === null
          : expected.content !== null && current.content.equals(expected.content))
      ) {
        throw new Error(`File changed during rewind: ${path}`);
      }
    };
    if (content === null) {
      checkCurrent();
      if (expected.content !== null) unlinkSync(safePath);
      return;
    }

    mkdirSync(dirname(safePath), { recursive: true });
    const temporaryPath = safePath + ".cobun-rollback-" + randomUUID() + ".tmp";
    let descriptor: number | undefined;
    try {
      descriptor = openSync(temporaryPath, "wx", mode ?? expected.mode ?? 0o666);
      writeFileSync(descriptor, content);
      if (mode !== undefined) fchmodSync(descriptor, mode);
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      checkCurrent();
      if (expected.content === null) linkSync(temporaryPath, safePath);
      else renameSync(temporaryPath, safePath);
      this.fsyncParentDirectory(dirname(safePath));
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
