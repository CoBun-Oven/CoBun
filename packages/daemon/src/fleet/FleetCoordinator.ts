import { randomBytes } from "node:crypto";
import {
  createFleetJobId,
  FleetCompletionSchema,
  FleetJobIdSchema,
  FleetJobPositionSchema,
  FleetJobSubmitSchema,
  FleetLeaseIdSchema,
  FleetWorkerIdSchema,
  type FleetCompletion,
  type FleetJobId,
  type FleetJobPosition,
  type FleetJobRecord,
  type FleetJobSubmit,
  type FleetWorkerId,
} from "./FleetProtocol.js";
import {
  fleetJobRecord,
  FleetStoredJobSchema,
  FleetStorageCapacity,
  MAX_FLEET_JOBS,
  type FleetCoordinatorPersistence,
  type FleetStoredJob,
  type FleetTransactionResult,
} from "./FleetPersistence.js";
import {
  fleetClaimDigest,
  fleetCompletionDigest,
  FleetReceiptError,
  redactFleetSecrets,
  type FleetClaimKey,
} from "./FleetReceipt.js";

export type {
  FleetCoordinatorPersistence,
  FleetStoredJob,
  FleetTransactionResult,
} from "./FleetPersistence.js";
export type { FleetCompletion } from "./FleetProtocol.js";
export type { FleetClaimKey } from "./FleetReceipt.js";

const LEASE_MS = 60_000;

export interface FleetCoordinatorOptions {
  persistence?: FleetCoordinatorPersistence;
  leaseMs?: number;
  now?: () => Date;
}

/** Provider-neutral scheduler. Durable hosts serialize job transitions through their persistence adapter. */
export class FleetCoordinator {
  private records: FleetStoredJob[] = [];
  private readonly leaseMs: number;
  private readonly now: () => Date;

  public constructor(private readonly options: FleetCoordinatorOptions = {}) {
    const leaseMs = options.leaseMs ?? LEASE_MS;
    this.leaseMs = Number.isSafeInteger(leaseMs)
      ? Math.max(10_000, Math.min(leaseMs, 15 * 60_000))
      : LEASE_MS;
    this.now = options.now ?? (() => new Date());
  }

  public submit(input: FleetJobSubmit, requestedId?: FleetJobId): FleetJobRecord {
    const parsed = FleetJobSubmitSchema.parse(input);
    const id = requestedId === undefined
      ? createFleetJobId(randomBytes(16))
      : FleetJobIdSchema.parse(requestedId);
    return this.transact(jobs => {
      jobs.recoverExpired();
      const existing = jobs.records.get(id);
      if (existing) {
        if (
          existing.originId === parsed.originId
          && existing.workspaceRef === parsed.workspaceRef
          && existing.prompt === parsed.prompt
          && existing.maxAttempts === parsed.maxAttempts
        ) return fleetJobRecord(existing);
        throw new Error(`Fleet job id already exists with different content: ${id}`);
      }
      if (jobs.records.size >= MAX_FLEET_JOBS)
        throw new FleetStorageCapacity(`Fleet job retention limit reached (${MAX_FLEET_JOBS}).`);
      const timestamp = jobs.now.toISOString();
      return fleetJobRecord(jobs.put({
        schemaVersion: 1,
        id,
        ...parsed,
        state: "queued",
        attempt: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      }));
    });
  }

  public count(): number {
    return this.transact(jobs => jobs.records.size);
  }

  public list(limit = 100): FleetJobRecord[] {
    return this.transact(jobs => {
      jobs.recoverExpired();
      return [...jobs.records.values()]
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .slice(0, Math.max(1, Math.min(limit, MAX_FLEET_JOBS)))
        .map(fleetJobRecord);
    });
  }

  /** Read a live page in creation order without moving jobs when they change state. */
  public listByCreation(limit: number, after?: FleetJobPosition): FleetJobRecord[] {
    const cursor = after && FleetJobPositionSchema.parse(after);
    return this.transact(jobs => {
      jobs.recoverExpired();
      return [...jobs.records.values()]
        .filter(job => !cursor || compareCreation(cursor, job) < 0)
        .sort(compareCreation)
        .slice(0, Math.max(1, Math.min(limit, MAX_FLEET_JOBS)))
        .map(fleetJobRecord);
    });
  }

  public inspect(id: FleetJobId): FleetJobRecord | undefined {
    const parsed = FleetJobIdSchema.parse(id);
    return this.transact(jobs => {
      jobs.recoverExpired();
      const record = jobs.records.get(parsed);
      return record && fleetJobRecord(record);
    });
  }

  public claim(workerId: FleetWorkerId, key?: FleetClaimKey): FleetJobRecord | undefined {
    const worker = FleetWorkerIdSchema.parse(workerId);
    const digest = key && fleetClaimDigest(worker, key);
    return this.transact(jobs => {
      if (digest) {
        const existing = jobs.findClaim(worker, digest);
        if (existing) return fleetJobRecord(existing);
      }
      jobs.recoverExpired();
      let next: FleetStoredJob | undefined;
      for (const record of jobs.records.values()) {
        if (record.state === "queued" && (!next || record.createdAt < next.createdAt))
          next = record;
      }
      if (!next) return undefined;
      return fleetJobRecord(jobs.update(next, {
        state: "leased",
        lease: {
          workerId: worker,
          leaseId: `lease_${randomBytes(16).toString("hex")}`,
          expiresAt: new Date(jobs.now.getTime() + this.leaseMs).toISOString(),
        },
        ...(digest
          ? { claimReceipts: [...(next.claimReceipts ?? []), { attempt: next.attempt, digest }] }
          : {}),
      }));
    });
  }

  /** Read a retained claim while the original worker still owns its live lease. */
  public lookupClaim(workerId: FleetWorkerId, key: FleetClaimKey): FleetJobRecord {
    const worker = FleetWorkerIdSchema.parse(workerId);
    const digest = fleetClaimDigest(worker, key);
    return this.transact(jobs => {
      const claim = jobs.findClaim(worker, digest);
      if (!claim) throw new FleetReceiptError("claim_receipt_not_found");
      return fleetJobRecord(claim);
    });
  }

  public heartbeat(id: FleetJobId, workerId: FleetWorkerId, leaseId: string): FleetJobRecord {
    return this.transact(jobs => {
      const record = jobs.requireLease(id, workerId, leaseId);
      return fleetJobRecord(jobs.update(record, {
        lease: {
          ...record.lease,
          expiresAt: new Date(jobs.now.getTime() + this.leaseMs).toISOString(),
        },
      }));
    });
  }

  public complete(
    id: FleetJobId,
    workerId: FleetWorkerId,
    leaseId: string,
    completion: FleetCompletion,
  ): FleetJobRecord {
    const outcome = FleetCompletionSchema.parse(completion);
    const digest = fleetCompletionDigest(
      FleetJobIdSchema.parse(id),
      FleetWorkerIdSchema.parse(workerId),
      FleetLeaseIdSchema.parse(leaseId),
      outcome,
    );
    return this.transact(jobs => {
      const previous = jobs.require(id);
      if (previous.completionReceipt === digest) return fleetJobRecord(previous);
      const record = jobs.requireLease(id, workerId, leaseId);
      if (outcome.patch && outcome.patch.ownership.ownerId !== workerId)
        throw new Error("Fleet patch ownership does not belong to the completing worker.");
      return fleetJobRecord(jobs.update(record, {
        state: outcome.state,
        lease: undefined,
        patch: outcome.patch,
        resultDigest: outcome.resultDigest,
        error: outcome.error ? redactFleetSecrets(outcome.error).slice(0, 4_000) : undefined,
        completionReceipt: digest,
      }));
    });
  }

  /** Confirm a committed outcome without advancing the job. */
  public lookupCompletion(
    id: FleetJobId,
    workerId: FleetWorkerId,
    leaseId: string,
    completion: FleetCompletion,
  ): FleetJobRecord {
    const jobId = FleetJobIdSchema.parse(id);
    const digest = fleetCompletionDigest(
      jobId,
      FleetWorkerIdSchema.parse(workerId),
      FleetLeaseIdSchema.parse(leaseId),
      FleetCompletionSchema.parse(completion),
    );
    return this.transact(jobs => {
      const job = jobs.records.get(jobId);
      if (job?.completionReceipt !== digest)
        throw new FleetReceiptError("completion_receipt_not_found");
      return fleetJobRecord(job);
    });
  }

  public cancel(id: FleetJobId): FleetJobRecord {
    return this.transact(jobs => {
      const record = jobs.require(id);
      if (["succeeded", "failed", "canceled", "expired"].includes(record.state))
        return fleetJobRecord(record);
      return fleetJobRecord(jobs.update(record, {
        state: "canceled",
        lease: undefined,
        error: "Canceled by an authenticated fleet controller.",
      }));
    });
  }

  public recoverExpired(at?: Date): FleetJobRecord[] {
    return this.transact(jobs => jobs.recoverExpired(at).map(fleetJobRecord));
  }

  private transact<T>(transition: (jobs: FleetJobs) => T): T {
    const run = (current: readonly FleetStoredJob[]): FleetTransactionResult<T> => {
      const jobs = new FleetJobs(current, this.now());
      const result = structuredClone(transition(jobs));
      return { result, records: jobs.snapshot() };
    };
    if (this.options.persistence) return this.options.persistence.transact(run);
    const next = run(this.records);
    if (next.records) this.records = next.records;
    return next.result;
  }
}

function compareCreation(left: FleetJobPosition, right: FleetJobPosition): number {
  return Date.parse(right.createdAt) - Date.parse(left.createdAt)
    || right.id.localeCompare(left.id);
}

/** A single transition's working state, published only after the transition returns. */
class FleetJobs {
  private readonly jobs = new Map<FleetJobId, FleetStoredJob>();
  private changed = false;

  public constructor(current: readonly FleetStoredJob[], public readonly now: Date) {
    for (const record of current) {
      if (this.jobs.has(record.id)) throw new Error("Fleet storage contains duplicate job IDs.");
      this.jobs.set(record.id, record);
    }
  }

  public get records(): ReadonlyMap<FleetJobId, FleetStoredJob> {
    return this.jobs;
  }

  public snapshot(): FleetStoredJob[] | undefined {
    return this.changed ? [...this.jobs.values()] : undefined;
  }

  public put(record: FleetStoredJob): FleetStoredJob {
    const validated = FleetStoredJobSchema.parse(record);
    this.jobs.set(validated.id, validated);
    this.changed = true;
    return validated;
  }

  public update(record: FleetStoredJob, patch: Partial<FleetStoredJob>): FleetStoredJob {
    return this.put({ ...record, ...patch, updatedAt: this.now.toISOString() });
  }

  public require(id: FleetJobId): FleetStoredJob {
    const record = this.jobs.get(FleetJobIdSchema.parse(id));
    if (!record) throw new Error(`Fleet job not found: ${id}`);
    return record;
  }

  public findClaim(worker: FleetWorkerId, digest: string): FleetStoredJob | undefined {
    for (const job of this.jobs.values()) {
      const receipt = job.claimReceipts?.find(receipt => receipt.digest === digest);
      if (!receipt) continue;
      if (
        job.state !== "leased" || receipt.attempt !== job.attempt
        || job.lease?.workerId !== worker || Date.parse(job.lease.expiresAt) <= this.now.getTime()
      ) throw new FleetReceiptError("claim_closed");
      return job;
    }
    return undefined;
  }

  public requireLease(
    id: FleetJobId,
    workerId: FleetWorkerId,
    leaseId: string,
  ): FleetStoredJob & { lease: NonNullable<FleetStoredJob["lease"]> } {
    const record = this.require(id);
    const worker = FleetWorkerIdSchema.parse(workerId);
    const lease = FleetLeaseIdSchema.parse(leaseId);
    if (
      record.state !== "leased"
      || !record.lease
      || record.lease.workerId !== worker
      || record.lease.leaseId !== lease
    ) throw new Error("Fleet job lease is stale or belongs to another worker.");
    if (Date.parse(record.lease.expiresAt) <= this.now.getTime())
      throw new Error("Fleet job lease has expired.");
    return { ...record, lease: record.lease };
  }

  public recoverExpired(at = this.now): FleetStoredJob[] {
    const recovered: FleetStoredJob[] = [];
    const threshold = at.getTime();
    if (!Number.isFinite(threshold)) throw new Error("Fleet lease recovery time is invalid.");
    for (const record of this.jobs.values()) {
      if (
        record.state !== "leased"
        || !record.lease
        || Date.parse(record.lease.expiresAt) > threshold
      ) continue;
      const updated = record.attempt >= record.maxAttempts
        ? this.update(record, {
          state: "expired",
          lease: undefined,
          error: "Fleet worker lease expired and retry budget was exhausted.",
        })
        : this.update(record, {
          state: "queued",
          attempt: record.attempt + 1,
          lease: undefined,
          error: "Previous fleet worker lease expired; job requeued.",
        });
      recovered.push(updated);
    }
    return recovered;
  }
}
