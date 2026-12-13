import { createHash } from "node:crypto";
import { canonicalJsonStringify, redactSecrets } from "@cobun-oven/shared";
import { FleetClaimKeySchema, type FleetCompletion } from "./FleetProtocol.js";

export interface FleetClaimKey {
  key: string;
  /** The server supplies the authenticated requester. */
  principalId?: string;
}

export function fleetClaimDigest(workerId: string, claim: FleetClaimKey): string {
  return digest([
    "fleet-claim-v1",
    claim.principalId ?? null,
    workerId,
    FleetClaimKeySchema.parse(claim.key),
  ]);
}

export function fleetCompletionDigest(
  jobId: string,
  workerId: string,
  leaseId: string,
  completion: FleetCompletion,
): string {
  return digest(["fleet-completion-v1", jobId, workerId, leaseId, completion]);
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJsonStringify(value)).digest("hex");
}

export function redactFleetSecrets(message: string): string {
  return redactSecrets(message).replace(/\b(?:lease|claim)_[a-f0-9]{32}\b/gi, "***REDACTED***");
}

export class FleetReceiptError extends Error {
  constructor(
    public readonly code:
      | "claim_receipt_not_found"
      | "completion_receipt_not_found"
      | "claim_closed",
  ) {
    super(
      {
        claim_receipt_not_found: "No Fleet claim receipt was found.",
        completion_receipt_not_found: "No matching Fleet completion receipt was found.",
        claim_closed: "The original Fleet claim can no longer be used.",
      }[code],
    );
  }

  public get status(): number {
    return this.code === "claim_closed" ? 409 : 404;
  }
}
