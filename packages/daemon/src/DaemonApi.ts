import { z } from "zod";
import { DaemonTaskIdSchema, DaemonTaskRecordSchema, MAX_DAEMON_TASKS } from "./DaemonProtocol.js";
import { DaemonAuditEntrySchema } from "./DaemonAuditProtocol.js";

// Keep attempt capabilities and persistence metadata out of every public task response.
export const PublicTaskSchema = DaemonTaskRecordSchema.transform(task => {
  if (task.owner) delete task.owner.leaseId;
  return task;
});

const count = z.number().int().nonnegative();
export const DaemonDiagnosticsSchema = z.object({
  concurrency: count,
  queuePasses: count,
  queueFailures: count,
  consecutiveFailures: count,
  guardWaits: count,
  runnerStarts: count,
  eventWriteFailures: count,
  terminalRetries: count,
  terminalFailures: count,
  observerFailures: count,
  invalidRecords: count,
  eventStreams: count,
});
export type DaemonDiagnostics = z.infer<typeof DaemonDiagnosticsSchema>;

export const HealthSchema = z.object({
  schemaVersion: z.literal(1),
  ok: z.literal(true),
  protocolVersion: z.literal(1),
  instanceId: z.string().regex(/^daemon_[a-f0-9]{24,64}$/),
  accepting: z.boolean(),
  diagnostics: DaemonDiagnosticsSchema.optional(),
  activeTasks: z.number().int().nonnegative().max(32),
});

export const TaskEnvelopeSchema = z.object({
  schemaVersion: z.literal(1),
  ok: z.literal(true),
  task: PublicTaskSchema,
});

// Continuations use a fixed selection of IDs so a concurrent update cannot move an
// item across offset-based pages. Keep the URL small even with a signed bearer.
export const MAX_TASK_BATCH = 32;
export const PageBytesSchema = z.coerce.number().int().min(64 * 1024).max(64 * 1024 * 1024);
export const TaskListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_DAEMON_TASKS).prefault(100),
  pageBytes: PageBytesSchema.optional(),
  ids: z.array(DaemonTaskIdSchema).min(1).max(MAX_TASK_BATCH)
    .refine(ids => new Set(ids).size === ids.length).optional(),
}).refine(query => !query.ids || (query.pageBytes && query.ids.length <= query.limit));

export const TaskListSchema = z.object({
  schemaVersion: z.literal(1),
  ok: z.literal(true),
  tasks: z.array(PublicTaskSchema).max(MAX_DAEMON_TASKS),
  remainingIds: z.array(DaemonTaskIdSchema).max(MAX_DAEMON_TASKS).optional(),
}).refine(page => {
  const ids = [...page.tasks.map(task => task.id), ...page.remainingIds ?? []];
  return ids.length <= MAX_DAEMON_TASKS && new Set(ids).size === ids.length;
}, "Duplicate or excessive daemon task IDs.");

export const SubmitEnvelopeSchema = TaskEnvelopeSchema.extend({ replayed: z.boolean().optional() });
export const EventReadQuerySchema = z.object({
  after: z.number().int().min(0).max(5_000).prefault(0),
  limit: z.number().int().min(1).max(500).prefault(200),
});
export const AuditEnvelopeSchema = z.object({
  schemaVersion: z.literal(1),
  ok: z.literal(true),
  verification: z.object({
    valid: z.boolean(),
    entries: z.number().int().nonnegative(),
    lastDigest: z.string().regex(/^[a-f0-9]{64}$/),
    error: z.string().optional(),
  }),
  entries: z.array(DaemonAuditEntrySchema).max(500),
});

export const RemovedSchema = z.object({
  schemaVersion: z.literal(1),
  ok: z.literal(true),
  removed: z.object({
    id: DaemonTaskIdSchema,
    state: z.string().min(1),
    attempt: z.number().int().positive(),
  }),
});

/** Resolve exact shapes before the server checks scopes or touches a task. */
export function taskOperation(method: string | undefined, suffix: string[]) {
  if (suffix.length === 0 && method === "GET") return { action: "detail", scope: "read" } as const;
  if (suffix.length === 0 && method === "DELETE")
    return { action: "remove", scope: "admin" } as const;
  if (suffix.length !== 1) return;
  const [action] = suffix;
  if (method === "GET" && action === "events") return { action, scope: "read" } as const;
  if (method === "POST" && (action === "cancel" || action === "resume"))
    return { action, scope: "control" } as const;
}
