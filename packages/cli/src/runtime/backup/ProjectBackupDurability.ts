import { closeSync, fsyncSync, mkdirSync, openSync, renameSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Flush a directory entry where Node and the filesystem expose directory fsync. */
export function syncBackupDirectory(directory: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(directory, "r");
  try {
    fsyncSync(fd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "ENOSYS") throw error;
  } finally {
    closeSync(fd);
  }
}

/** Persist each newly created directory's name before publishing files inside it. */
export function ensureBackupDirectory(directory: string, mode?: number): void {
  const firstCreated = mkdirSync(directory, { recursive: true, mode });
  // Windows skips directory fsync and mkdir can return a namespaced path.
  if (!firstCreated || process.platform === "win32") return;
  const existingParent = dirname(resolve(firstCreated));
  for (let parent = dirname(resolve(directory));; parent = dirname(parent)) {
    syncBackupDirectory(parent);
    if (parent === existingParent) return;
    if (parent === dirname(parent)) throw Error("Unexpected backup directory ancestry.");
  }
}

/** Persist the destination name before flushing removal of the source name. */
export function renameBackupPath(source: string, destination: string): void {
  renameSync(source, destination);
  const sourceParent = dirname(source), destinationParent = dirname(destination);
  syncBackupDirectory(destinationParent);
  if (sourceParent !== destinationParent) syncBackupDirectory(sourceParent);
}
