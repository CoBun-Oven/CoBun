import { z } from "zod";
import type { SessionTraceBundle, SessionUsage } from "@cobun-oven/session";
import type {
  AcceptanceUsage,
  AcceptanceReliability,
  AcceptanceTaskResult,
} from "./AcceptanceSuite.js";

const count = z.number().int().nonnegative();
const ratio = z.number().min(0).max(1).nullable();
const perSuccess = z.number().finite().nonnegative().nullable();
const EfficiencySchema = z.object({
  verifiedTasks: count,
  firstPassTasks: count,
  firstPassRate: ratio,
  repairTasks: count,
  firstRepairTasks: count,
  firstRepairRate: ratio,
  totalModelTurns: count.nullable(),
  totalToolRuns: count.nullable(),
  toolRunsPerSuccess: perSuccess,
  tasksWithKnownCost: count,
  totalCostUsd: perSuccess,
  costPerSuccessUsd: perSuccess,
});
export const AcceptanceSummarySchema = z.object({
  delivery: z.object({
    resumedTasks: count.nullable(),
    recoveredTasks: count.nullable(),
    recoveryRate: ratio,
    tokensPerSuccess: perSuccess,
    totalDurationMs: count,
    weightedCacheRate: ratio,
  }).optional(),
  efficiency: EfficiencySchema.optional(),
  completionRate: z.number().finite().min(0).max(1),
  verificationPassRate: z.number().finite().min(0).max(1),
  crashOrAbortRate: z.number().finite().min(0).max(1),
  medianDurationMs: z.number().int().nonnegative(),
  totalInputTokens: z.number().int().nonnegative(),
  totalOutputTokens: z.number().int().nonnegative(),
  totalCacheReadTokens: z.number().int().nonnegative(),
  totalApprovalRequests: z.number().int().nonnegative(),
  totalToolFailures: z.number().int().nonnegative(),
  unintendedFileChangeFindings: z.number().int().nonnegative(),
});

export type AcceptanceSummary = z.infer<typeof AcceptanceSummarySchema>;

/** Aggregate objective harness signals without averaging away failed tasks. */
export function buildAcceptanceSummary(
  results: AcceptanceTaskResult[],
): AcceptanceSummary {
  const total = results.length;
  const durations = results
    .map((result) => result.durationMs)
    .sort((left, right) => left - right);
  const midpoint = Math.floor(durations.length / 2);
  const medianDurationMs = durations.length === 0
    ? 0
    : durations.length % 2 === 1
    ? durations[midpoint]
    : Math.round((durations[midpoint - 1] + durations[midpoint]) / 2);
  const verificationChecks = results.flatMap((result) => result.checks);
  const verificationPasses = verificationChecks.filter(
    (check) => check.passed && (check.exitCode === undefined || check.exitCode === 0),
  ).length;
  const sumUsage = (field: keyof AcceptanceUsage) =>
    results.reduce((sum, result) => {
      const value = result.usage?.[field];
      return sum + (typeof value === "number" ? value : 0);
    }, 0);
  const passed = results.filter(r => r.passed).length;
  const observed = results.filter(r => r.reliability?.verificationHistory?.length);
  const firstPassTasks =
    observed.filter(r => r.passed && r.reliability?.verificationHistory?.[0]).length;
  const failedFirst = observed.filter(r => !r.reliability?.verificationHistory?.[0]);
  const firstRepairTasks =
    failedFirst.filter(r => r.passed && r.reliability?.verificationHistory?.[1]).length;
  const known = results.filter(r => r.usage?.costKnown === true && !r.usage.pendingCostUsd);
  const totalCostUsd = total && known.length === total
    ? Number(sumUsage("costUsd").toFixed(12))
    : null;
  const sumCounter = (field: "toolRuns" | "modelTurns") =>
    results.every(r => r.reliability?.[field] !== undefined)
      ? results.reduce((n, r) => n + (r.reliability?.[field] ?? 0), 0)
      : null;
  const totalToolRuns = sumCounter("toolRuns");
  const reliable = total > 0 && results.every(result => result.reliability);
  const resumed = results.filter(result => result.reliability?.resumedCount);
  const recovered = resumed.filter(result => result.passed).length;
  const metered = results.every(result => result.usage && result.usage.inputTokens > 0);
  const input = sumUsage("inputTokens");
  const reads = sumUsage("cacheReadTokens");
  return {
    delivery: {
      resumedTasks: reliable ? resumed.length : null,
      recoveredTasks: reliable ? recovered : null,
      recoveryRate: reliable && resumed.length ? recovered / resumed.length : null,
      totalDurationMs: results.reduce((sum, result) => sum + result.durationMs, 0),
      tokensPerSuccess: metered && passed ? (input + sumUsage("outputTokens")) / passed : null,
      weightedCacheRate:
        metered && input && results.every(r => r.usage!.cacheReadTokens <= r.usage!.inputTokens)
          ? reads / input
          : null,
    },
    efficiency: {
      verifiedTasks: observed.length,
      firstPassTasks,
      firstPassRate: observed.length ? firstPassTasks / observed.length : null,
      repairTasks: failedFirst.length,
      firstRepairTasks,
      firstRepairRate: failedFirst.length ? firstRepairTasks / failedFirst.length : null,
      totalModelTurns: sumCounter("modelTurns"),
      totalToolRuns,
      toolRunsPerSuccess: passed && totalToolRuns !== null ? totalToolRuns / passed : null,
      tasksWithKnownCost: known.length,
      totalCostUsd,
      costPerSuccessUsd: passed && totalCostUsd !== null ? totalCostUsd / passed : null,
    },
    completionRate: total > 0 ? results.filter((result) => result.passed).length / total : 0,
    verificationPassRate: verificationChecks.length > 0
      ? verificationPasses / verificationChecks.length
      : 0,
    crashOrAbortRate: total > 0
      ? results.filter((result) => result.agentStatus !== "completed")
        .length / total
      : 0,
    medianDurationMs,
    totalInputTokens: sumUsage("inputTokens"),
    totalOutputTokens: sumUsage("outputTokens"),
    totalCacheReadTokens: sumUsage("cacheReadTokens"),
    totalApprovalRequests: results.reduce(
      (sum, result) => sum + (result.reliability?.approvalRequests ?? 0),
      0,
    ),
    totalToolFailures: results.reduce(
      (sum, result) => sum + (result.reliability?.toolFailures ?? 0),
      0,
    ),
    unintendedFileChangeFindings: results.reduce(
      (sum, result) =>
        sum
        + result.failureReasons.filter((reason) => reason.startsWith("forbidden_file_changed:"))
          .length,
      0,
    ),
  };
}

/** Extract actual verification rounds from the durable audit. A suite with
 * several commands is a single attempt. The external scorer is independent.
 */
export function acceptanceTraceEvidence(trace: SessionTraceBundle) {
  const { session, metrics } = trace;
  const verificationHistory = trace.events.flatMap(event => {
    if (event.type !== "verification_attempt") return [];
    return [z.object({ success: z.boolean() }).parse(event.payload).success];
  });
  const usage = acceptanceUsage(session);
  const reliability: AcceptanceReliability = {
    // The journal counter restarts on resume. Routing decisions span the whole session.
    attempts: Math.max(trace.journal?.attempt ?? 0, metrics.routingDecisions),
    modelTurns: metrics.routingDecisions,
    toolRuns: metrics.toolRuns,
    toolFailures: metrics.toolFailures,
    deniedTools: metrics.deniedTools,
    approvalRequests: trace.toolCalls.filter(c => c.permissionDecision === "ask").length,
    compactions: metrics.compactions,
    resumedCount: metrics.resumedCount,
    verificationHistory,
    verificationRuns: verificationHistory.length,
    checkpoints: trace.events.filter(e => e.type === "checkpoint_created").length,
  };
  return { usage, reliability };
}

/** Include every settled cost while marking pending or unpriced usage as incomplete. */
export function acceptanceUsage(session: SessionUsage): AcceptanceUsage {
  const inputTokens = session.totalInputTokens;
  const cacheReadTokens = session.totalCacheReadTokens ?? 0;
  return {
    inputTokens,
    cacheReadTokens,
    outputTokens: session.totalOutputTokens,
    cacheHitRate: inputTokens ? Math.min(1, cacheReadTokens / inputTokens) : 0,
    costUsd: session.totalCostEstimate,
    costKnown: session.costEstimateKnown === true && !session.pendingCostEstimate,
    pendingCostUsd: session.pendingCostEstimate ?? 0,
  };
}
