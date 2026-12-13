import { z } from "zod";

export const BackgroundTaskStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "killed",
  "timed_out",
  "outcome_unknown",
]);

/** Metadata available to task lists across sessions, including after restart. */
export const BackgroundTaskSummarySchema = z.object({
  id: z.string().regex(/^bg_[a-f0-9]{16}$/),
  sessionId: z.string().min(1).max(256),
  status: BackgroundTaskStatusSchema,
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().optional(),
  durationMs: z.number().int().nonnegative().nullable(),
  exitCode: z.number().int().nullable(),
  signal: z.string().max(64).optional(),
  outputBytes: z.number().int().nonnegative(),
  droppedOutputBytes: z.number().int().nonnegative(),
  outputTruncated: z.boolean(),
  outputUnavailable: z.boolean().optional(),
});
export type BackgroundTaskMetadata = z.infer<typeof BackgroundTaskSummarySchema>;

/** Bounded per-session receipts, readable after losing the original process handle. */
export const BackgroundTaskRecordSchema = BackgroundTaskSummarySchema.extend({
  command: z.string().max(100_000),
  cwd: z.string().max(32_768),
  stdout: z.string().max(8192),
  stderr: z.string().max(8192),
});
export type BackgroundTaskRecord = z.infer<typeof BackgroundTaskRecordSchema>;
