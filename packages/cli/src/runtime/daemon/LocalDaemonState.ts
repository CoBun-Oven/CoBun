import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ensurePrivateDirectory,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";
import { z } from "zod";

const MAX_METADATA_BYTES = 64 * 1024;

export const DaemonMetadataSchema = z.object({
  schemaVersion: z.literal(1),
  protocolVersion: z.literal(1),
  pid: z.number().int().positive(),
  startedAt: z.string().datetime(),
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65_535),
  protocol: z.enum(["http", "https"]),
  tokenPath: z.string().min(1).max(4_096),
  roots: z.array(z.string().min(1).max(4_096)).max(64),
}).strict();

export type DaemonMetadata = z.infer<typeof DaemonMetadataSchema>;

/** The local process owns its discovery file from startup through shutdown. */
export class LocalDaemonState {
  public readonly tokenPath: string;
  private readonly metadataPath: string;
  private readonly ownerPath: string;

  constructor(public readonly directory: string) {
    this.tokenPath = join(directory, "token");
    this.metadataPath = join(directory, "daemon.json");
    this.ownerPath = join(directory, "owner.sqlite");
  }

  public read(): DaemonMetadata | undefined {
    const metadata = this.readMetadata();
    if (metadata && resolve(metadata.tokenPath) === resolve(this.tokenPath)) return metadata;
  }

  private readMetadata(): DaemonMetadata | undefined {
    const raw = readBoundedRegularFile(this.metadataPath, MAX_METADATA_BYTES);
    if (!raw) return undefined;
    try {
      return DaemonMetadataSchema.parse(JSON.parse(raw));
    } catch {
      return undefined;
    }
  }

  /** Hold across listener setup, runner shutdown, and discovery cleanup. */
  public acquire(): (() => void) | undefined {
    for (const directory of [resolve(this.directory, ".."), this.directory]) {
      const stat = lstatSync(directory, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw new Error("Invalid local daemon data directory.");
    }
    ensurePrivateDirectory(this.directory);
    return tryAcquireLocalWriterLock(this.ownerPath);
  }

  public write(metadata: DaemonMetadata): void {
    const validated = DaemonMetadataSchema.parse(metadata);
    const data = `${JSON.stringify(validated, null, 2)}\n`;
    if (Buffer.byteLength(data) > MAX_METADATA_BYTES)
      throw new Error("Local daemon discovery record exceeds its storage limit.");
    replacePrivateFileAtomically(this.metadataPath, data);
  }

  public clear(metadata: DaemonMetadata): void {
    const saved = this.read();
    if (saved && sameDaemon(saved, metadata))
      replacePrivateFileAtomically(this.metadataPath, "{}\n");
  }

  /** Check the observed startup generation while its local stop request drains. */
  public isRunning(metadata: DaemonMetadata): boolean {
    const current = this.read();
    if (current && !sameDaemon(current, metadata)) return false;
    return this.isOwned() || Boolean(current && daemonPidExists(current.pid));
  }

  public hasLiveDaemon(): boolean {
    if (this.isOwned()) return true;
    // Legacy records may spell the directory differently. This check never opens the token.
    const current = this.readMetadata();
    return Boolean(current && daemonPidExists(current.pid));
  }

  /** Detect ownership even before the discovery file is published. */
  public isOwned(): boolean {
    if (!lstatSync(this.ownerPath, { throwIfNoEntry: false })) return false;
    const release = tryAcquireLocalWriterLock(this.ownerPath);
    if (!release) return true;
    release();
    return false;
  }
}

function sameDaemon(left: DaemonMetadata, right: DaemonMetadata): boolean {
  return left.pid === right.pid && left.startedAt === right.startedAt;
}

function daemonPidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}
