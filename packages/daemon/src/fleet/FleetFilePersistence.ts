import { lstatSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import {
  ensurePrivateDirectory,
  readBoundedRegularFileBuffer,
  replacePrivateFileAtomically,
  resolveSafePath,
  stableFileIdentity,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";
import {
  FleetStoredJobSchema,
  FleetStorageBusy,
  FleetStorageCapacity,
  FleetStorageUnavailable,
  MAX_FLEET_JOBS,
  type FleetCoordinatorPersistence,
  type FleetStoredJob,
  type FleetTransactionResult,
} from "./FleetPersistence.js";
import { MAX_FLEET_ATTEMPTS } from "./FleetProtocol.js";

const FLEET_CAPACITY_BYTES = 32 * 1024 * 1024;
// A live record needs room for its longest lease and recovery diagnostic, or a small
// terminal outcome with its digest and receipt. Claim receipts grow with attempts.
const TRANSITION_METADATA_BYTES = 512;
const CLAIM_RECEIPT_BYTES = Buffer.byteLength(JSON.stringify({
  attempt: MAX_FLEET_ATTEMPTS,
  digest: "0".repeat(64),
})) + 1;
// A version 1 snapshot may already use the old limit without reserving any transition space.
const MAX_FLEET_FILE_BYTES = FLEET_CAPACITY_BYTES
  + MAX_FLEET_JOBS * (TRANSITION_METADATA_BYTES + MAX_FLEET_ATTEMPTS * CLAIM_RECEIPT_BYTES);
const LOCK_TIMEOUT_MS = 1_000;

const FleetFileSchema = z.object({
  schemaVersion: z.literal(1),
  records: z.array(FleetStoredJobSchema).max(MAX_FLEET_JOBS),
}).strict().refine(
  ({ records }) => new Set(records.map(record => record.id)).size === records.length,
  {
    path: ["records"],
    message: "Fleet storage contains duplicate job IDs.",
  },
);

/** Local JSON adapter. Coordinators sharing the file serialize read, transition, and publication. */
export class FleetFilePersistence implements FleetCoordinatorPersistence {
  private readonly root: string;
  private cachedSnapshot?: {
    identity: string;
    records: FleetStoredJob[];
    bytes: number;
  };

  public constructor(rootDirectory: string, private readonly relativePath = "fleet/jobs.json") {
    this.root = resolve(rootDirectory);
  }

  public transact<T>(
    transition: (current: readonly FleetStoredJob[]) => FleetTransactionResult<T>,
  ): T {
    return this.withLock(file => {
      const current = this.readSnapshotCached(file);
      const capacity = Math.max(
        FLEET_CAPACITY_BYTES,
        current.bytes + transitionReserve(current.records),
      );
      const { result, records } = transition(current.records);
      if (records !== undefined) {
        this.cachedSnapshot = undefined;
        writeSnapshot(file, records, capacity);
      }
      return result;
    });
  }

  /** Read a consistent snapshot for export or maintenance. */
  public load(): FleetStoredJob[] {
    return this.withLock(file => this.readSnapshotCached(file).records);
  }

  /** Replace the snapshot explicitly for import or maintenance. */
  public save(records: FleetStoredJob[]): void {
    this.withLock(file => {
      this.cachedSnapshot = undefined;
      writeSnapshot(file, records);
    });
  }

  private readSnapshotCached(file: string): { records: FleetStoredJob[]; bytes: number } {
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    const identity = stat && stat.isFile() && stat.nlink === 1n
      ? stableFileIdentity(stat)
      : undefined;
    if (identity && this.cachedSnapshot?.identity === identity) {
      return {
        records: structuredClone(this.cachedSnapshot.records),
        bytes: this.cachedSnapshot.bytes,
      };
    }
    const fresh = readSnapshot(file);
    if (identity) {
      this.cachedSnapshot = {
        identity,
        records: structuredClone(fresh.records),
        bytes: fresh.bytes,
      };
    } else {
      this.cachedSnapshot = undefined;
    }
    return fresh;
  }

  private withLock<T>(operation: (file: string) => T): T {
    let file: string;
    let release: (() => void) | undefined;
    try {
      file = resolveSafePath(this.root, this.relativePath);
      ensurePrivateDirectory(dirname(file));
      release = tryAcquireLocalWriterLock(`${file}.lock.sqlite`, LOCK_TIMEOUT_MS);
    } catch (error) {
      throw new FleetStorageUnavailable(error);
    }
    if (!release) throw new FleetStorageBusy();
    try {
      return operation(file);
    } finally {
      release();
    }
  }
}

function readSnapshot(file: string): { records: FleetStoredJob[]; bytes: number } {
  try {
    const raw = readBoundedRegularFileBuffer(file, MAX_FLEET_FILE_BYTES);
    if (!raw) return { records: [], bytes: 0 };
    const { records } = FleetFileSchema.parse(JSON.parse(raw.toString("utf8")));
    return { records, bytes: raw.byteLength };
  } catch (error) {
    throw new FleetStorageUnavailable(error);
  }
}

function writeSnapshot(
  file: string,
  records: FleetStoredJob[],
  capacity = FLEET_CAPACITY_BYTES,
): void {
  const parsed = FleetFileSchema.parse({ schemaVersion: 1, records });
  const data = serializeSnapshot(parsed.records);
  const bytes = Buffer.byteLength(data);
  const footprint = bytes + transitionReserve(parsed.records);
  if (bytes > MAX_FLEET_FILE_BYTES || footprint > capacity) {
    throw new FleetStorageCapacity("Fleet snapshot exceeds its storage limit.");
  }
  try {
    replacePrivateFileAtomically(file, data);
  } catch (error) {
    throw new FleetStorageUnavailable(error);
  }
}

function serializeSnapshot(records: readonly FleetStoredJob[]): string {
  return JSON.stringify({ schemaVersion: 1, records }) + "\n";
}

function transitionReserve(records: readonly FleetStoredJob[]): number {
  let reserved = 0;
  for (const job of records) {
    if (job.state !== "queued" && job.state !== "leased") continue;
    const { state, attempt, updatedAt, lease, error, claimReceipts, resultDigest } = job;
    const used = Buffer.byteLength(JSON.stringify({
      state,
      attempt,
      updatedAt,
      lease,
      error,
      claimReceipts,
      resultDigest,
    }));
    reserved += Math.max(
      0,
      TRANSITION_METADATA_BYTES + job.maxAttempts * CLAIM_RECEIPT_BYTES - used,
    );
  }
  return reserved;
}
