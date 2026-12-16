import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import {
  ensurePrivateDirectory,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";
import {
  createAuditEntry,
  EMPTY_AUDIT_DIGEST,
  MAX_AUDIT_ENTRIES,
  MAX_AUDIT_FILE_BYTES,
  MAX_AUDIT_LINE_BYTES,
  parseAuditEntry,
  type DaemonAuditEntry,
  type DaemonAuditInput,
} from "./DaemonAuditProtocol.js";

const AuditHeadSchema = z.object({
  entries: z.number().int().min(0).max(MAX_AUDIT_ENTRIES),
  lastDigest: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().min(0).max(MAX_AUDIT_FILE_BYTES),
  revision: z.string().max(256).nullable(),
}).strict();
const AuditStateSchema = z.object({
  schemaVersion: z.literal(1),
  head: AuditHeadSchema,
  pending: z.string().max(MAX_AUDIT_LINE_BYTES).optional(),
}).strict();
type AuditHead = z.infer<typeof AuditHeadSchema>;
type AuditState = z.infer<typeof AuditStateSchema>;

interface ObservedAudit {
  head: AuditHead;
  entries: DaemonAuditEntry[];
  partialBytes: number;
}

/** Serialize audit operations across processes without a lock that outlives its owner. */
export function withDaemonAuditFile<T>(
  path: string,
  writable: boolean,
  operation: (file: DaemonAuditFile) => T,
): T {
  ensurePrivateDirectory(dirname(path));
  const release = tryAcquireLocalWriterLock(`${path}.lock.sqlite`, 250);
  if (!release) throw new Error("Daemon audit storage is busy.");
  const file = new DaemonAuditFile(path);
  try {
    file.open(writable);
    return operation(file);
  } finally {
    try {
      file.close();
    } finally {
      release();
    }
  }
}

/** A JSONL file opened and inspected while its audit lock is held. */
class DaemonAuditFile {
  private descriptor?: number;
  private readonly checkpointPath: string;
  private prefix = createHash("sha256");

  constructor(private readonly path: string) {
    this.checkpointPath = `${path}.head.json`;
  }

  public open(writable: boolean): void {
    const leaf = lstatSync(this.path, { throwIfNoEntry: false });
    if (!leaf) return;
    assertPrivateFile(leaf);
    this.descriptor = openSync(
      this.path,
      (writable ? constants.O_RDWR : constants.O_RDONLY) | (constants.O_NOFOLLOW ?? 0),
    );
  }

  public close(): void {
    if (this.descriptor !== undefined) closeSync(this.descriptor);
  }

  public initialize(): AuditHead {
    const state = this.readCheckpoint();
    const head = this.recover(state, true);
    if (
      !state || state.pending !== undefined || state.head.revision !== this.contentRevision(head)
    ) {
      this.writeCheckpoint(head);
    }
    return head;
  }

  public append(input: DaemonAuditInput): DaemonAuditEntry {
    let head = this.recover(this.readCheckpoint());
    if (head.entries >= MAX_AUDIT_ENTRIES) {
      throw new Error(`Daemon audit retention limit reached (${MAX_AUDIT_ENTRIES}).`);
    }
    const entry = createAuditEntry(input, head);
    const line = Buffer.from(JSON.stringify(entry) + "\n");
    if (line.byteLength > MAX_AUDIT_LINE_BYTES)
      throw new Error("Daemon audit entry is too large.");
    if (head.bytes + line.byteLength > MAX_AUDIT_FILE_BYTES)
      throw new Error("Daemon audit log exceeds its size limit.");
    if (this.descriptor === undefined) {
      this.descriptor = openSync(
        this.path,
        constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      head = { ...head, revision: this.fileStatus().revision };
    }
    this.writeCheckpoint(head, line.toString("utf8"));
    this.assertUnchanged(head.revision);
    writeEntireLine(this.descriptor, line, head.bytes);
    fsyncSync(this.descriptor);
    const written = this.fileStatus();
    if (
      written.bytes !== head.bytes + line.byteLength
      || !this.readBytes(head.bytes, line.byteLength).equals(line)
    )
      throw new Error("Daemon audit file changed during append.");
    this.assertUnchanged(written.revision);
    this.prefix.update(line);
    this.writeCheckpoint({
      entries: head.entries + 1,
      lastDigest: entry.digest,
      ...written,
    });
    return entry;
  }

  public snapshot(limit: number): ObservedAudit {
    return this.observe(this.readCheckpoint(), limit, true);
  }

  private recover(state: AuditState | undefined, verifyAll = false): AuditHead {
    const observed = this.observe(state, 0, verifyAll);
    if (state?.pending === undefined || this.descriptor === undefined) return observed.head;
    this.assertUnchanged(observed.head.revision);
    if (observed.partialBytes > 0) ftruncateSync(this.descriptor, observed.head.bytes);
    fsyncSync(this.descriptor);
    return { ...observed.head, ...this.fileStatus() };
  }

  private observe(state: AuditState | undefined, limit: number, verifyAll: boolean): ObservedAudit {
    const current = this.fileStatus();
    this.prefix = createHash("sha256");
    if (!state) {
      const scan = this.scan(current.bytes, limit);
      this.assertUnchanged(current.revision);
      return { head: { ...scan.tip, ...current }, entries: scan.entries, partialBytes: 0 };
    }
    const committed = state.head;
    if (current.bytes < committed.bytes)
      throw new Error("Daemon audit log is shorter than its committed checkpoint.");
    if (state.pending === undefined && current.bytes !== committed.bytes)
      throw new Error("Daemon audit log has bytes beyond its committed checkpoint.");
    const head = { ...committed, revision: current.revision };
    // Equal-length edits may share both file timestamps. Only skip JSON parsing
    // when the actual bytes and chain tip match a previously verified prefix.
    const hasContentRevision = committed.revision?.startsWith("sha256:");
    if (!verifyAll && state.pending === undefined && hasContentRevision) {
      const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, committed.bytes));
      for (let offset = 0; offset < committed.bytes;) {
        const chunk = this.readBytes(
          offset,
          Math.min(buffer.length, committed.bytes - offset),
          buffer,
        );
        this.prefix.update(chunk);
        offset += chunk.length;
      }
      if (this.contentRevision(head) !== committed.revision)
        throw new Error("Daemon audit prefix does not match its committed checkpoint.");
      this.assertUnchanged(current.revision);
      return { head, entries: [], partialBytes: 0 };
    }
    const scan = this.scan(committed.bytes, limit);
    if (
      scan.tip.entries !== committed.entries || scan.tip.lastDigest !== committed.lastDigest
      || (hasContentRevision && this.contentRevision(head) !== committed.revision)
    )
      throw new Error("Daemon audit prefix does not match its committed checkpoint.");
    this.assertUnchanged(current.revision);
    if (state.pending === undefined) {
      return { head, entries: scan.entries, partialBytes: 0 };
    }
    return this.observePending(state.pending, head, scan.entries, current.bytes, limit);
  }

  private observePending(
    pending: string,
    head: AuditHead,
    entries: DaemonAuditEntry[],
    fileBytes: number,
    limit: number,
  ): ObservedAudit {
    const line = Buffer.from(pending);
    if (
      line.length === 0 || line.indexOf(10) !== line.length - 1
      || head.entries >= MAX_AUDIT_ENTRIES || head.bytes + line.length > MAX_AUDIT_FILE_BYTES
    ) throw new Error("Daemon audit checkpoint has an invalid pending entry.");
    const staged = parseAuditEntry(line.subarray(0, -1), head.lastDigest);
    const tailBytes = fileBytes - head.bytes;
    if (
      tailBytes > line.length
      || !this.readBytes(head.bytes, tailBytes).equals(line.subarray(0, tailBytes))
    )
      throw new Error("Daemon audit tail does not match its staged entry.");
    this.assertUnchanged(head.revision);
    if (tailBytes < line.length) return { head, entries, partialBytes: tailBytes };
    this.prefix.update(line);
    return {
      head: { ...head, entries: head.entries + 1, lastDigest: staged.digest, bytes: fileBytes },
      entries: limit > 0 ? [...entries, staged].slice(-limit) : [],
      partialBytes: 0,
    };
  }

  private scan(bytes: number, limit: number) {
    const data = this.readBytes(0, bytes);
    this.prefix.update(data);
    let count = 0;
    let lastDigest = EMPTY_AUDIT_DIGEST;
    const recent: DaemonAuditEntry[] = [];
    for (let offset = 0; offset < bytes;) {
      const end = data.indexOf(10, offset);
      if (end === -1) throw new Error("Daemon audit log ends in an incomplete entry.");
      const line = data.subarray(offset, data[end - 1] === 13 ? end - 1 : end);
      offset = end + 1;
      if (line.length === 0) continue;
      if (count === MAX_AUDIT_ENTRIES) throw new Error("Daemon audit log exceeds its entry limit.");
      const entry = parseAuditEntry(line, lastDigest);
      lastDigest = entry.digest;
      if (limit > 0) recent[count % limit] = entry;
      count++;
    }
    const pivot = limit > 0 && count > limit ? count % limit : 0;
    return {
      tip: { entries: count, lastDigest },
      entries: pivot ? [...recent.slice(pivot), ...recent.slice(0, pivot)] : recent,
    };
  }

  private fileStatus(): Pick<AuditHead, "bytes" | "revision"> {
    if (this.descriptor === undefined) {
      if (lstatSync(this.path, { throwIfNoEntry: false }))
        throw new Error("Daemon audit file appeared during inspection.");
      return { bytes: 0, revision: null };
    }
    const stat = fstatSync(this.descriptor, { bigint: true });
    const leaf = lstatSync(this.path, { bigint: true, throwIfNoEntry: false });
    assertPrivateFile(stat);
    if (!leaf || !leaf.isFile() || stat.dev !== leaf.dev || stat.ino !== leaf.ino)
      throw new Error("Daemon audit file was replaced during inspection.");
    if (stat.size > BigInt(MAX_AUDIT_FILE_BYTES))
      throw new Error("Daemon audit log exceeds its size limit.");
    return {
      bytes: Number(stat.size),
      revision: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"),
    };
  }

  private assertUnchanged(revision: string | null): void {
    if (this.fileStatus().revision !== revision)
      throw new Error("Daemon audit file changed during inspection.");
  }

  private readBytes(start: number, length: number, buffer?: Buffer): Buffer {
    if (length === 0) return Buffer.alloc(0);
    if (this.descriptor === undefined) throw new Error("Daemon audit log is missing.");
    const data = buffer?.subarray(0, length) ?? Buffer.allocUnsafe(length);
    for (let offset = 0; offset < length;) {
      const bytes = readSync(this.descriptor, data, offset, length - offset, start + offset);
      if (bytes === 0) throw new Error("Daemon audit log changed while being read.");
      offset += bytes;
    }
    return data;
  }

  private readCheckpoint(): AuditState | undefined {
    const stat = lstatSync(this.checkpointPath, { throwIfNoEntry: false });
    if (stat) assertPrivateFile(stat);
    const raw = readBoundedRegularFile(this.checkpointPath, 2 * MAX_AUDIT_LINE_BYTES + 4096);
    return raw === undefined ? undefined : AuditStateSchema.parse(JSON.parse(raw));
  }

  /** Keep filesystem revisions local to an open descriptor. Persist a content revision instead. */
  private contentRevision(head: AuditHead): string {
    return "sha256:"
      + this.prefix.copy().update(`:${head.entries}:${head.lastDigest}`).digest("hex");
  }

  private writeCheckpoint(head: AuditHead, pending?: string): void {
    const state: AuditState = {
      schemaVersion: 1,
      head: { ...head, revision: this.contentRevision(head) },
      pending,
    };
    replacePrivateFileAtomically(this.checkpointPath, JSON.stringify(state) + "\n");
  }
}

function assertPrivateFile(stat: { isFile(): boolean; nlink: number | bigint }): void {
  if (!stat.isFile() || Number(stat.nlink) !== 1)
    throw new Error("Daemon audit storage must use regular files without additional links.");
}

function writeEntireLine(descriptor: number, line: Buffer, position: number): void {
  for (let offset = 0; offset < line.length;) {
    const written = writeSync(descriptor, line, offset, line.length - offset, position + offset);
    if (written === 0) throw new Error("Could not write the daemon audit entry.");
    offset += written;
  }
}
