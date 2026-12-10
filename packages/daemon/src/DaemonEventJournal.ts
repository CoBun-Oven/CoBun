import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { readBoundedRegularFileBuffer } from "@cobun-oven/shared";
import { DaemonEventSchema, type DaemonEvent, type DaemonEventPage } from "./DaemonProtocol.js";

export const MAX_JOURNAL_BYTES = 32 * 1024 * 1024;
interface JournalCursor {
  eventCount: number;
  journalBytes?: number;
}

/** Older records commit by line count. Locate that boundary once on the next append. */
function committedLength(cursor: JournalCursor, read: () => Buffer): number {
  if (cursor.journalBytes !== undefined) return cursor.journalBytes;
  if (!cursor.eventCount) return 0;
  const bytes = read();
  let offset = 0;
  for (let i = 0; i < cursor.eventCount; i++) {
    const newline = bytes.indexOf(10, offset);
    if (newline < 0) throw new Error("Daemon journal is missing committed events.");
    offset = newline + 1;
  }
  return offset;
}

/** Append under the task lock. The caller commits the returned offset with the task record. */
export function appendJournalEvent(
  path: string,
  cursor: JournalCursor,
  event: DaemonEvent,
): number | undefined {
  if (existsSync(path) && !lstatSync(path).isFile())
    throw new Error("Daemon event journal must be a regular file.");
  const fd = openSync(
    path,
    constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_JOURNAL_BYTES)
      throw new Error("Invalid daemon event journal.");
    const start = committedLength(cursor, () => readFileSync(fd));
    if (start > stat.size) throw new Error("Daemon journal is shorter than the committed record.");
    const line = Buffer.from(JSON.stringify(event) + "\n");
    if (start + line.length > MAX_JOURNAL_BYTES) return undefined;
    if (stat.size !== start) ftruncateSync(fd, start);
    let written = 0;
    while (written < line.length) {
      written += writeSync(fd, line, written, line.length - written, start + written);
    }
    fsyncSync(fd);
    return start + line.length;
  } finally {
    closeSync(fd);
  }
}

/** Replay only the prefix committed by the corresponding task record. */
export function readJournalPage(
  path: string,
  cursor: JournalCursor,
  after: number,
  limit: number,
): DaemonEventPage {
  const bytes = readBoundedRegularFileBuffer(path, MAX_JOURNAL_BYTES);
  if (!bytes) return { events: [], resyncRequired: after > 0 || cursor.eventCount > 0 };
  const end = committedLength(cursor, () => bytes);
  if (end > bytes.length) throw new Error("Daemon journal is shorter than the committed record.");
  const events = bytes.toString("utf8", 0, end).split("\n").filter(Boolean).map(line =>
    DaemonEventSchema.parse(JSON.parse(line))
  );
  const first = events[0]?.sequence;
  const last = events.at(-1)?.sequence;
  return {
    events: events.filter(event => event.sequence > after).slice(0, limit),
    firstSequence: first,
    lastSequence: last,
    resyncRequired: after > (last ?? 0) || (first !== undefined && after < first - 1),
  };
}
