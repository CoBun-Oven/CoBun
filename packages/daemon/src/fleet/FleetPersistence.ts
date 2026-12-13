import { z } from "zod";
import { FleetJobRecordSchema, MAX_FLEET_ATTEMPTS, type FleetJobRecord } from "./FleetProtocol.js";

export const MAX_FLEET_JOBS = 10_000;

const ReceiptDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const FleetStoredJobSchema = FleetJobRecordSchema.extend({
  claimReceipts: z.array(
    z.object({
      attempt: z.number().int().min(1).max(MAX_FLEET_ATTEMPTS),
      digest: ReceiptDigestSchema,
    }).strict(),
  ).max(MAX_FLEET_ATTEMPTS).optional(),
  completionReceipt: ReceiptDigestSchema.optional(),
}).refine(
  job => !job.completionReceipt || job.state === "succeeded" || job.state === "failed",
  { path: ["completionReceipt"], message: "Fleet completion receipts require a terminal outcome." },
);
export type FleetStoredJob = z.infer<typeof FleetStoredJobSchema>;

/** Project stored state onto the worker-facing protocol without internal receipt metadata. */
export function fleetJobRecord(record: FleetStoredJob): FleetJobRecord {
  const job = { ...record };
  delete job.claimReceipts;
  delete job.completionReceipt;
  return job;
}

export interface FleetTransactionResult<T> {
  result: T;
  records?: FleetStoredJob[];
}

/** Read current state and publish changes in one transaction, preserving private receipt fields. */
export interface FleetCoordinatorPersistence {
  transact<T>(
    transition: (current: readonly FleetStoredJob[]) => FleetTransactionResult<T>,
  ): T;
}

export class FleetStorageBusy extends Error {
  constructor() {
    super("Fleet storage is busy in another process.");
  }
}

export class FleetStorageCapacity extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class FleetStorageUnavailable extends Error {
  constructor(cause: unknown) {
    super("Fleet storage could not confirm the transaction.", { cause });
  }
}
