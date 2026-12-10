import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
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
  path: string;
  content: Buffer | null;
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
    const expectedStates = new Map<string, string | Buffer | null>();

    try {
      for (const checkpoint of checkpoints) {
        for (const backup of checkpoint.backups) {
          const safePath = resolveSafePath(this.cwd, backup.path);
          if (!currentStates.has(safePath)) {
            const content = this.readCurrentContent(safePath, backup.path);
            currentStates.set(safePath, { path: backup.path, content });
            expectedStates.set(safePath, content);
          }
          if (backup.expectedHash !== undefined) {
            if (backup.expectedHash === null) {
              throw new Error(
                `Cannot verify the edit completed for ${backup.path}. Review the file before restoring it.`,
              );
            }
            const previous = expectedStates.get(safePath);
            const actualHash = previous == null
              ? null
              : createHash("sha256").update(previous).digest("hex");
            if (actualHash !== backup.expectedHash) {
              throw new Error(
                `Newer changes in ${backup.path} would be overwritten. Review the file before restoring it.`,
              );
            }
          }
          expectedStates.set(safePath, backup.originalContent);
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
          if (backup.expectedHash !== undefined) {
            const content = this.readCurrentContent(safePath, backup.path);
            if (
              content === null
              || createHash("sha256").update(content).digest("hex") !== backup.expectedHash
            ) {
              throw new Error(`File changed during rewind: ${backup.path}`);
            }
          }
          this.restoreContent(backup.path, backup.originalContent);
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
          const content = this.readCurrentContent(safePath, backup.path);
          const matches = backup.originalContent === null
            ? content === null
            : content?.equals(Buffer.from(backup.originalContent));
          if (!matches) throw new Error("File changed after rewind wrote it.");
          this.restoreContent(original.path, original.content);
        } catch (compensationError: unknown) {
          compensationErrors.push(
            `${original.path}: ${toErrorMessage(compensationError)}`,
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

  private readCurrentContent(
    safePath: string,
    displayPath: string,
  ): Buffer | null {
    try {
      const stats = lstatSync(safePath);
      if (stats.isSymbolicLink() || !stats.isFile()) {
        throw new Error(
          `Rollback target must be a regular file: ${displayPath}`,
        );
      }
      const content = readBoundedRegularFileBuffer(
        safePath,
        ROLLBACK_FILE_MAX_BYTES,
      );
      if (content === undefined) {
        throw new Error(`Rollback target disappeared: ${displayPath}`);
      }
      return content;
    } catch (error: unknown) {
      if (isFileSystemError(error, "ENOENT")) return null;
      throw error;
    }
  }

  private restoreContent(path: string, content: string | Buffer | null): void {
    let safePath = resolveSafePath(this.cwd, path);
    try {
      const stats = lstatSync(safePath);
      if (stats.isSymbolicLink() || !stats.isFile()) {
        throw new Error(`Rollback target must be a regular file: ${path}`);
      }
    } catch (error: unknown) {
      if (!isFileSystemError(error, "ENOENT")) throw error;
    }

    if (content === null) {
      // File did not exist before execution, so delete it on rollback.
      if (existsSync(safePath)) unlinkSync(safePath);
      return;
    }

    mkdirSync(dirname(safePath), { recursive: true });
    safePath = resolveSafePath(this.cwd, path);
    this.replaceFileAtomically(safePath, content);
  }

  /**
   * Publish each restored file with a same-directory atomic rename. A crash
   * while the temporary file is being written therefore leaves the original
   * target intact instead of exposing a truncated source file.
   */
  private replaceFileAtomically(path: string, content: string | Buffer): void {
    const temporaryPath = `${path}.cobun-rollback-${process.pid}-${randomUUID()}.tmp`;
    const existingMode = existsSync(path) ? statSync(path).mode : undefined;
    let descriptor: number | undefined;
    try {
      descriptor = openSync(
        temporaryPath,
        "wx",
        existingMode === undefined ? 0o666 : existingMode,
      );
      writeFileSync(descriptor, content);
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporaryPath, path);
      this.fsyncParentDirectory(dirname(path));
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

function isFileSystemError(error: unknown, code: string): boolean {
  return (
    typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === code
  );
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
