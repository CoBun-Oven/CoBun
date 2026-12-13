import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { MigrationError, readBoundedRegularFile } from "@cobun-oven/shared";

const SESSION_SNAPSHOT_MAX_BYTES = 256 * 1024 * 1024;
const CURRENT_SESSION_SNAPSHOT_VERSION = 1;

export interface SessionSnapshotSchema<T> {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: unknown };
}

/** Read one bounded session snapshot and fail closed on future durable data. */
export function readValidatedSessionSnapshot<T>(
  filePath: string,
  schema: SessionSnapshotSchema<T>,
): T | undefined {
  try {
    const raw = readBoundedRegularFile(filePath, SESSION_SNAPSHOT_MAX_BYTES);
    if (raw === undefined) return undefined;
    const value: unknown = JSON.parse(raw);
    rejectFutureSnapshotVersion(value, filePath);
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  } catch (error: unknown) {
    if (error instanceof MigrationError && error.code === "future_version") {
      throw error;
    }
    return undefined;
  }
}

/** Reject newer durable data before attempting recovery or replacement. */
export function rejectFutureSnapshotVersion(value: unknown, filePath: string): void {
  if (
    typeof value !== "object"
    || value === null
    || Array.isArray(value)
    || !("schemaVersion" in value)
  ) {
    return;
  }
  const version = value.schemaVersion;
  if (
    typeof version === "number"
    && Number.isSafeInteger(version)
    && version > CURRENT_SESSION_SNAPSHOT_VERSION
  ) {
    throw new MigrationError(
      "future_version",
      `Session snapshot ${filePath} uses unsupported schema version ${version}. Upgrade CoBun before modifying this project.`,
    );
  }
}

/** Flush a snapshot and preserve the last valid version before replacement. */
export function writeSessionSnapshot<T>(
  filePath: string,
  value: T,
  schema: SessionSnapshotSchema<T>,
): void {
  const serialized = JSON.stringify(value, null, 2);
  if (serialized === undefined) {
    throw new Error(`Unable to serialize JSON for ${filePath}.`);
  }

  if (Buffer.byteLength(serialized) > SESSION_SNAPSHOT_MAX_BYTES)
    throw Error("Session snapshot exceeds its read limit.");
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let temporaryFd: number | undefined;
  try {
    temporaryFd = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(temporaryFd, serialized, { encoding: "utf8" });
    fsyncSync(temporaryFd);
    closeSync(temporaryFd);
    temporaryFd = undefined;
    preserveLastKnownGoodFile(filePath, schema);
    replaceFileAtomically(temporaryPath, filePath);
    syncParentDirectory(filePath);
  } finally {
    if (temporaryFd !== undefined) {
      try {
        closeSync(temporaryFd);
      } catch {
        // The descriptor may already have been closed by a failed write.
      }
    }
    try {
      rmSync(temporaryPath, { force: true });
    } catch {
      // A cleanup failure must not hide the original write/rename failure.
    }
  }
}

/** Flush directory entry updates when the filesystem supports it. */
export function syncParentDirectory(filePath: string): void {
  if (process.platform === "win32") return;
  let directoryFd: number | undefined;
  try {
    directoryFd = openSync(dirname(filePath), "r");
    fsyncSync(directoryFd);
  } catch {
    // Some filesystems do not support directory fsync. The file itself was
    // already flushed, so keep the portable fallback functional.
  } finally {
    if (directoryFd !== undefined) {
      try {
        closeSync(directoryFd);
      } catch {
        // Cleanup must not hide an otherwise successful durable write.
      }
    }
  }
}

function preserveLastKnownGoodFile<T>(
  filePath: string,
  schema: SessionSnapshotSchema<T>,
): void {
  const previous = readValidatedSessionSnapshot(filePath, schema);
  if (previous === undefined) return;
  const backupPath = `${filePath}.bak`;
  const temporaryBackupPath = `${backupPath}.${process.pid}.${randomUUID()}.tmp`;
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporaryBackupPath, "wx", 0o600);
    writeFileSync(descriptor, JSON.stringify(previous, null, 2), "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    replaceFileAtomically(temporaryBackupPath, backupPath);
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original backup persistence failure.
      }
    }
    try {
      rmSync(temporaryBackupPath, { force: true });
    } catch {
      // Backup cleanup must not hide the primary persistence result.
    }
  }
}

function replaceFileAtomically(
  temporaryPath: string,
  destinationPath: string,
): void {
  try {
    renameSync(temporaryPath, destinationPath);
    return;
  } catch (error: unknown) {
    const code = typeof error === "object"
        && error !== null
        && "code" in error
        && typeof error.code === "string"
      ? error.code
      : "";
    if (!["EPERM", "EEXIST", "ENOTEMPTY"].includes(code)) throw error;
  }

  // Windows can reject rename-over-existing even after both handles are
  // closed. Rotate the previous file to a unique backup, install the complete
  // temp file, then remove the backup. Restore it if installation fails.
  const backupPath = `${destinationPath}.${process.pid}.${randomUUID()}.bak`;
  let previousMoved = false;
  try {
    if (existsSync(destinationPath)) {
      renameSync(destinationPath, backupPath);
      previousMoved = true;
    }
    renameSync(temporaryPath, destinationPath);
    if (previousMoved) {
      try {
        rmSync(backupPath, { force: true });
      } catch {
        // A stale backup is safer than failing an otherwise valid write.
      }
    }
  } catch (error: unknown) {
    if (
      previousMoved
      && existsSync(backupPath)
      && !existsSync(destinationPath)
    ) {
      try {
        renameSync(backupPath, destinationPath);
      } catch {
        // Preserve the replacement failure; the uniquely named backup remains
        // available for recovery.
      }
    }
    throw error;
  } finally {
    if (existsSync(destinationPath)) {
      try {
        rmSync(backupPath, { force: true });
      } catch {
        // Cleanup must not mask a successful replacement.
      }
    }
  }
}
