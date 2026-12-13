import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJsonStringify, redactSecrets } from "@cobun-oven/shared";

export const MAX_AUDIT_FILE_BYTES = 32 * 1024 * 1024;
export const MAX_AUDIT_ENTRIES = 100_000;
const MAX_METADATA_KEYS = 64;
const MAX_METADATA_VALUE_CHARS = 2_000;

export const DaemonAuditOutcomeSchema = z.enum([
  "accepted",
  "denied",
  "failed",
]);
export type DaemonAuditOutcome = z.infer<typeof DaemonAuditOutcomeSchema>;

export const DaemonAuditEntrySchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().regex(/^audit_[a-f0-9]{32}$/),
    timestamp: z.string().datetime(),
    principalId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/),
    authMethod: z.string().regex(/^[a-z][a-z0-9._:-]{0,63}$/),
    action: z.string().regex(/^[a-z][a-z0-9._:-]{0,127}$/),
    outcome: DaemonAuditOutcomeSchema,
    requestId: z
      .string()
      .regex(/^[A-Za-z0-9._:-]{1,128}$/)
      .optional(),
    taskId: z
      .string()
      .regex(/^task_[a-f0-9]{24,64}$/)
      .optional(),
    metadata: z
      .record(z.string(), z.string().max(MAX_METADATA_VALUE_CHARS))
      .superRefine((value, context) => {
        if (Object.keys(value).length > MAX_METADATA_KEYS) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Audit metadata has too many keys.",
          });
        }
      })
      .prefault({}),
    previousDigest: z.string().regex(/^[a-f0-9]{64}$/),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type DaemonAuditEntry = z.infer<typeof DaemonAuditEntrySchema>;

export interface DaemonAuditInput {
  principalId: string;
  authMethod: string;
  action: string;
  outcome: DaemonAuditOutcome;
  requestId?: string;
  taskId?: string;
  metadata?: Record<string, unknown>;
  now?: Date;
}

export interface DaemonAuditVerification {
  valid: boolean;
  entries: number;
  lastDigest: string;
  error?: string;
}

export const MAX_AUDIT_LINE_BYTES = MAX_METADATA_VALUE_CHARS * MAX_METADATA_KEYS;
export const EMPTY_AUDIT_DIGEST = "0".repeat(64);
const auditDecoder = new TextDecoder("utf-8", { fatal: true });

export interface DaemonAuditTip {
  entries: number;
  lastDigest: string;
}

export function createAuditEntry(input: DaemonAuditInput, tip: DaemonAuditTip): DaemonAuditEntry {
  const timestamp = (input.now ?? new Date()).toISOString();
  const base = {
    schemaVersion: 1 as const,
    id: `audit_${
      createHash("sha256")
        .update(`${timestamp}\0${tip.entries}\0${tip.lastDigest}`)
        .digest("hex")
        .slice(0, 32)
    }`,
    timestamp,
    principalId: input.principalId,
    authMethod: input.authMethod,
    action: input.action,
    outcome: input.outcome,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.taskId ? { taskId: input.taskId } : {}),
    metadata: sanitizeMetadata(input.metadata),
    previousDigest: tip.lastDigest,
  };
  return DaemonAuditEntrySchema.parse({ ...base, digest: auditDigest(base) });
}

export function parseAuditEntry(line: Buffer, previousDigest: string): DaemonAuditEntry {
  if (line.byteLength + 1 > MAX_AUDIT_LINE_BYTES)
    throw new Error("Daemon audit entry is too large.");
  const entry = DaemonAuditEntrySchema.parse(
    JSON.parse(auditDecoder.decode(line)),
  );
  const { digest, ...data } = entry;
  if (entry.previousDigest !== previousDigest || digest !== auditDigest(data)) {
    throw new Error("Daemon audit entry does not match the hash chain.");
  }
  return entry;
}

function auditDigest(data: unknown): string {
  return createHash("sha256").update(canonicalJsonStringify(data), "utf8").digest("hex");
}

function sanitizeMetadata(
  input: Record<string, unknown> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (
    const [key, value] of Object.entries(input ?? {}).slice(
      0,
      MAX_METADATA_KEYS,
    )
  ) {
    if (!/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(key)) continue;
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    result[key] = redactSecrets(serialized ?? "null").slice(
      0,
      MAX_METADATA_VALUE_CHARS,
    );
  }
  return result;
}
