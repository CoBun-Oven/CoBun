import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  writeSync,
} from "node:fs";

import {
  MAX_DAEMON_EVENTS,
  DaemonEventSchema,
  type DaemonEvent,
  type DaemonEventPage,
} from "./DaemonProtocol.js";

export const MAX_JOURNAL_BYTES = 32 * 1024 * 1024;
interface JournalCursor {
  eventCount: number;
  journalBytes?: number;
  id?: string;
  eventsTruncated?: boolean;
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
  const leaf = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (leaf && (!leaf.isFile() || leaf.nlink !== 1n))
    throw new Error("Daemon event journal must be a regular file.");
  const fd = openSync(
    path,
    constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    const current = leaf ?? lstatSync(path, { bigint: true });
    if (
      !stat.isFile() || stat.nlink !== 1n || stat.dev !== current.dev || stat.ino !== current.ino
      || stat.size > MAX_JOURNAL_BYTES
    )
      throw new Error("Invalid daemon event journal.");
    const start = committedLength(cursor, () => readFileSync(fd));
    if (start > stat.size) throw new Error("Daemon journal is shorter than the committed record.");
    if ((start === 0) !== (cursor.eventCount === 0)) throw Error("Invalid daemon journal cursor.");
    if (start > 0) {
      const boundary = Buffer.alloc(1);
      readExactly(fd, boundary, start - 1);
      if (boundary[0] !== 10) throw Error("Invalid daemon journal boundary.");
    }
    const line = Buffer.from(JSON.stringify(event) + "\n");
    if (start + line.length > MAX_JOURNAL_BYTES) return undefined;
    if (Number(stat.size) !== start) ftruncateSync(fd, start);
    let written = 0;
    while (written < line.length) {
      const size = writeSync(fd, line, written, line.length - written, start + written);
      if (!size) throw Error("Daemon journal write made no progress.");
      written += size;
    }
    fsyncSync(fd);
    return start + line.length;
  } finally {
    closeSync(fd);
  }
}

interface JournalIndex {
  identity: string;
  revision: string;
  count: number;
  offsets: Uint32Array;
}

function readExactly(fd: number, buffer: Buffer, position: number, length = buffer.length): void {
  let read = 0;
  while (read < length) {
    const size = readSync(fd, buffer, read, length - read, position + read);
    if (!size) throw Error("Daemon journal is shorter than the committed record.");
    read += size;
  }
}

/** A bounded process-local index of immutable committed line endings. Event payloads stay on disk. */
export class DaemonJournalReader {
  private readonly indexes = new Map<string, JournalIndex>();

  public read(path: string, cursor: JournalCursor, after: number, limit: number): DaemonEventPage {
    const leaf = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!leaf)
      return {
        events: [],
        resyncRequired: after > 0 || cursor.eventCount > 0 || !!cursor.eventsTruncated,
      };
    if (!leaf.isFile() || leaf.nlink !== 1n)
      throw Error("Daemon event journal must be a regular file.");
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (
        !stat.isFile() || stat.nlink !== 1n || leaf.dev !== stat.dev || leaf.ino !== stat.ino
        || stat.size > MAX_JOURNAL_BYTES
      )
        throw Error("Invalid daemon event journal.");
      const end = cursor.journalBytes ?? Number(stat.size);
      if (end > stat.size) throw Error("Daemon journal is shorter than the committed record.");
      const offsets = this.index(
        path,
        fd,
        cursor,
        end,
        `${stat.dev}:${stat.ino}`,
        String(stat.ctimeNs),
      );
      const last = Math.min(after + limit, cursor.eventCount);
      const events: DaemonEvent[] = [];
      if (after < last) {
        const start = offsets[after]!;
        const page = Buffer.allocUnsafe(offsets[last]! - start);
        readExactly(fd, page, start);
        for (let index = after; index < last; index++) {
          const line = page.toString(
            "utf8",
            offsets[index]! - start,
            offsets[index + 1]! - start - 1,
          );
          const event = DaemonEventSchema.parse(JSON.parse(line));
          if (event.sequence !== index + 1 || (cursor.id && event.taskId !== cursor.id))
            throw Error("Daemon event does not match its committed journal position.");
          events.push(event);
        }
      }
      return {
        events,
        firstSequence: cursor.eventCount ? 1 : undefined,
        lastSequence: cursor.eventCount || undefined,
        resyncRequired: after > cursor.eventCount
          || (!!cursor.eventsTruncated && last === cursor.eventCount),
      };
    } finally {
      closeSync(fd);
    }
  }

  private index(
    path: string,
    fd: number,
    cursor: JournalCursor,
    end: number,
    identity: string,
    revision: string,
  ) {
    let index = this.indexes.get(path);
    this.indexes.delete(path);
    if (
      !index || index.identity !== identity || cursor.eventCount < index.count
      || (cursor.eventCount === index.count && revision !== index.revision)
      || index.offsets[index.count]! > end
    ) {
      index = { identity, revision, count: 0, offsets: new Uint32Array(MAX_DAEMON_EVENTS + 1) };
    }
    let position = index.offsets[index.count]!;
    if (index.count < cursor.eventCount) {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, end - position));
      while (position < end && index.count < cursor.eventCount) {
        const length = Math.min(buffer.length, end - position);
        readExactly(fd, buffer, position, length);
        const chunk = buffer.subarray(0, length);
        for (
          let newline = chunk.indexOf(10);
          newline !== -1 && index.count < cursor.eventCount;
          newline = chunk.indexOf(10, newline + 1)
        ) {
          index.offsets[++index.count] = position + newline + 1;
        }
        position += length;
      }
    }
    if (
      index.count !== cursor.eventCount
      || (cursor.journalBytes !== undefined && index.offsets[index.count] !== end)
    )
      throw Error("Daemon journal differs from the committed event count or byte offset.");
    index.revision = revision;
    this.indexes.set(path, index);
    if (this.indexes.size > 32) this.indexes.delete(this.indexes.keys().next().value!);
    return index.offsets;
  }
}
