import { TaskInstructionIdSchema } from "@cobun-oven/shared";
import { z } from "zod";

export const REMOTE_DAEMON_PROTOCOL_VERSION = 1 as const;
/** External identities may carry signatures and claims beyond the static token limit. */
export const MAX_DAEMON_BEARER_BYTES = 16 * 1024;
export const MAX_DAEMON_BODY_BYTES = 1 * 1024 * 1024;
export const MAX_DAEMON_EVENT_BYTES = 64 * 1024;
export const MAX_DAEMON_EVENTS = 5_000;
export const MAX_DAEMON_TASKS = 500;

export const DaemonTaskIdSchema = z
  .string()
  .regex(/^task_[a-f0-9]{24,64}$/, "Invalid daemon task id.");
export type DaemonTaskId = z.infer<typeof DaemonTaskIdSchema>;

/** Per-attempt capability; it is never exposed as a CLI argument. */
export const DaemonLeaseIdSchema = z
  .string()
  .regex(/^lease_[a-f0-9]{32}$/, "Invalid daemon lease id.");
export type DaemonLeaseId = z.infer<typeof DaemonLeaseIdSchema>;

export const DaemonScopeSchema = z.enum(["read", "submit", "control", "admin"]);
export type DaemonScope = z.infer<typeof DaemonScopeSchema>;

export const DaemonPrincipalSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
    token: z.string().min(32).max(256),
    scopes: z.array(DaemonScopeSchema).min(1).max(4),
  })
  .strict();
export type DaemonPrincipal = z.infer<typeof DaemonPrincipalSchema>;

/** Authenticated request identity used by static tokens and external IdPs. */
export const DaemonIdentitySchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/),
    scopes: z.array(DaemonScopeSchema).min(1).max(4),
    authMethod: z.string().regex(/^[a-z][a-z0-9._:-]{0,63}$/),
    issuer: z.string().url().max(2_048).optional(),
    keyId: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,128}$/)
      .optional(),
  })
  .strict();
export type DaemonIdentity = z.infer<typeof DaemonIdentitySchema>;

export const DaemonTaskStateSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "aborted",
  "canceled",
  "orphaned",
]);
export type DaemonTaskState = z.infer<typeof DaemonTaskStateSchema>;

/** Stable failure categories used by clients to decide whether resume is safe. */
export const DaemonFailureCodeSchema = z.enum([
  "canceled",
  "aborted",
  "lease_expired",
  "nonzero_exit",
  "runner_error",
  "unknown",
]);
export type DaemonFailureCode = z.infer<typeof DaemonFailureCodeSchema>;

export interface DaemonFailureMetadata {
  failureCode: DaemonFailureCode;
  retryable: boolean;
  recoveryHint: string;
}

/** Derive a bounded, deterministic recovery receipt for one terminal attempt. */
export function deriveDaemonFailureMetadata(
  state: DaemonTaskState,
  options: { error?: string; exitCode?: number } = {},
): DaemonFailureMetadata | undefined {
  if (state === "completed" || state === "queued" || state === "running") {
    return undefined;
  }
  if (state === "canceled") {
    return {
      failureCode: "canceled",
      retryable: false,
      recoveryHint: "Canceled explicitly. Resume the task only when you are ready to retry it.",
    };
  }
  if (state === "orphaned") {
    return {
      failureCode: "lease_expired",
      retryable: true,
      recoveryHint:
        "The previous daemon stopped renewing its lease. Inspect the workspace, then resume explicitly.",
    };
  }
  if (state === "aborted") {
    return {
      failureCode: "aborted",
      retryable: true,
      recoveryHint:
        "The daemon stopped before completion. Inspect partial changes, then resume explicitly.",
    };
  }
  if (options.exitCode !== undefined && options.exitCode !== 0) {
    return {
      failureCode: "nonzero_exit",
      retryable: true,
      recoveryHint:
        "The runner exited with a non-zero code. Review the recorded error and verification output before resuming.",
    };
  }
  if (options.error) {
    return {
      failureCode: "runner_error",
      retryable: true,
      recoveryHint:
        "The runner failed unexpectedly. Review the error and workspace state before resuming.",
    };
  }
  return {
    failureCode: "unknown",
    retryable: true,
    recoveryHint:
      "The task ended without a detailed failure receipt. Inspect the workspace before resuming.",
  };
}

const DaemonRunOptionsSchema = z
  .object({
    inspectionBudgetUsd: z.number().positive().max(1000).optional(),
    provider: z.string().trim().min(1).max(256).optional(),
    model: z.string().trim().min(1).max(256).optional(),
    agentProfile: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9-]*$/)
      .optional(),
    fullAccess: z.boolean().prefault(false),
    fullAccessConfirmed: z.boolean().prefault(false),
    resumeSessionId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[a-zA-Z0-9_-]+$/)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.inspectionBudgetUsd !== undefined
      && (value.fullAccess || !value.model || !value.provider || value.agentProfile
        || value.resumeSessionId)
    )
      context.addIssue({
        code: "custom",
        message:
          "Inspections need an explicit provider and model without profiles, resume or Full Access.",
      });
    if (value.fullAccess && !value.fullAccessConfirmed) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fullAccessConfirmed"],
        message: "Full Access requires explicit confirmation.",
      });
    }
  });

export const DaemonSubmissionKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);

export const DaemonStartTaskSchema = z
  .object({
    idempotencyKey: DaemonSubmissionKeySchema.optional(),
    cwd: z
      .string()
      .trim()
      .min(1)
      .max(4_096)
      .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
        message: "Task workspace cannot contain control characters.",
      }),
    prompt: z.string().trim().min(1).max(100_000),
    options: DaemonRunOptionsSchema.prefault({}),
  })
  .strict();
export type DaemonStartTask = z.infer<typeof DaemonStartTaskSchema>;
export const DaemonSubmissionLookupSchema = DaemonStartTaskSchema.extend({
  idempotencyKey: DaemonSubmissionKeySchema,
});
export type DaemonSubmissionLookup = z.infer<typeof DaemonSubmissionLookupSchema>;

const TaskAttemptSchema = z.number().int().min(1).max(100);
export const DaemonTaskControlSchema = z.object({ expectedAttempt: TaskAttemptSchema.optional() })
  .strict();

export const DaemonTaskRecordSchema = z.object({
  schemaVersion: z.literal(1),
  id: DaemonTaskIdSchema,
  cwd: z.string().min(1).max(4_096),
  prompt: z.string().min(1).max(100_000),
  options: DaemonRunOptionsSchema,
  state: DaemonTaskStateSchema,
  attempt: TaskAttemptSchema,
  sessionId: z.string().min(1).max(200).optional(),
  sessionInstructionId: TaskInstructionIdSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  startedAt: z.string().datetime().optional(),
  endedAt: z.string().datetime().optional(),
  exitCode: z.number().int().min(0).max(255).optional(),
  error: z.string().max(4_000).optional(),
  failureCode: DaemonFailureCodeSchema.optional(),
  retryable: z.boolean().optional(),
  recoveryHint: z.string().max(500).optional(),
  owner: z
    .object({
      instanceId: z.string().regex(/^daemon_[a-f0-9]{24,64}$/),
      /** Optional for backward-compatible reads of pre-lease v1 records. */
      leaseId: DaemonLeaseIdSchema.optional(),
      pid: z.number().int().positive(),
      startedAt: z.string().datetime(),
      leaseExpiresAt: z.string().datetime(),
    })
    .optional(),
  /** The retained events are a prefix. Inspect task state for later progress. */
  eventsTruncated: z.boolean().optional(),
  eventCount: z.number().int().nonnegative().max(MAX_DAEMON_EVENTS),
});
export type DaemonTaskRecord = z.infer<typeof DaemonTaskRecordSchema>;

export const DaemonEventSchema = z.object({
  schemaVersion: z.literal(1),
  taskId: DaemonTaskIdSchema,
  sequence: z.number().int().positive().max(MAX_DAEMON_EVENTS),
  timestamp: z.string().datetime(),
  type: z.string().regex(/^[a-z][a-z0-9_:-]{0,127}$/),
  payload: z.record(z.string(), z.unknown()).prefault({}),
});
export type DaemonEvent = z.infer<typeof DaemonEventSchema>;

export interface DaemonEventPage {
  events: DaemonEvent[];
  firstSequence?: number;
  lastSequence?: number;
  resyncRequired: boolean;
}

export const DaemonErrorSchema = z.object({
  schemaVersion: z.literal(REMOTE_DAEMON_PROTOCOL_VERSION),
  ok: z.literal(false),
  error: z.object({
    code: z.string().regex(/^[a-z][a-z0-9_:-]{0,63}$/),
    message: z.string().max(4_000),
  }),
});

export function daemonTaskIdFromRandomBytes(bytes: Uint8Array): DaemonTaskId {
  const value = Buffer.from(bytes).toString("hex").slice(0, 32);
  if (value.length < 24) throw new Error("Daemon task entropy is too short.");
  return `task_${value}`;
}
