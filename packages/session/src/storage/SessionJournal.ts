import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { syncParentDirectory } from "./SessionSnapshot.js";

export const SESSION_LOG_MAX_BYTES = 256 * 1024 * 1024;

/** Append one durable JSON record under the session lock, without following file aliases. */
export function appendJsonLine(file: string, value: unknown): void {
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1))
    throw Error("Invalid session journal file.");
  const line = JSON.stringify(value) + "\n";
  const fd = openSync(
    file,
    constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() || stat.nlink !== 1
      || (existing && (existing.ino !== stat.ino || existing.dev !== stat.dev))
    ) throw Error("Invalid session journal file.");
    // Audit readers skip individual torn records. Never fuse the next event to a partial line.
    const last = Buffer.alloc(1);
    if (stat.size && readSync(fd, last, 0, 1, stat.size - 1) !== 1)
      throw Error("Cannot inspect session journal tail.");
    const data = stat.size && last[0] !== 10 ? "\n" + line : line;
    if (stat.size + Buffer.byteLength(data) > SESSION_LOG_MAX_BYTES)
      throw Error("Session journal exceeds its read limit.");
    writeFileSync(fd, data, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (!existing) syncParentDirectory(file);
}
