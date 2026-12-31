import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { AcceptanceSuiteSchema, AcceptanceTaskResultSchema } from "./AcceptanceSuite.js";

import { buildAcceptanceSummary, AcceptanceSummarySchema } from "./AcceptanceMetrics.js";
export { AcceptanceSummarySchema, type AcceptanceSummary } from "./AcceptanceMetrics.js";

export const AcceptanceReportSchema = z
  .object({
    schemaVersion: z.literal(1),
    runId: z.string().trim().min(1).max(200),
    suite: z.string().trim().min(1).max(200),
    suiteMetadata: AcceptanceSuiteSchema.shape.metadata,
    startedAt: z.string().datetime(),
    completedAt: z.string().datetime(),
    passed: z.boolean(),
    passedTasks: z.number().int().nonnegative(),
    totalTasks: z.number().int().nonnegative(),
    summary: AcceptanceSummarySchema,
    results: z.array(AcceptanceTaskResultSchema).min(1).max(100),
  })
  .superRefine((report, context) => {
    const derived = buildAcceptanceSummary(report.results);
    if (!report.summary.delivery) delete derived.delivery;
    if (!report.summary.efficiency) delete derived.efficiency;
    if (
      !isDeepStrictEqual(report.summary, derived)
      || (report.suiteMetadata.definitionHash && !report.summary.efficiency)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["summary"],
        message: "Acceptance summary does not match task evidence.",
      });
    }
    const taskIds = new Set<string>();
    report.results.forEach((result, index) => {
      const reliability = result.reliability;
      if (
        reliability?.verificationHistory
        && reliability.verificationHistory.length !== reliability.verificationRuns
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["results", index, "reliability"],
          message: "Verification count disagrees with attempt history.",
        });
      }
      if (
        result.passed
        && (result.agentStatus !== "completed" || result.failureReasons.length
          || result.checks.some(c => !c.passed || (c.exitCode !== undefined && c.exitCode !== 0)))
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["results", index],
          message: "A passing result contradicts its task evidence.",
        });
      }
      if (taskIds.has(result.taskId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["results", index, "taskId"],
          message: `Duplicate acceptance result task id: ${result.taskId}`,
        });
      }
      taskIds.add(result.taskId);
    });
    if (report.totalTasks !== report.results.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["totalTasks"],
        message: "Acceptance totalTasks must equal the result count.",
      });
    }
    const observedPassedTasks = report.results.filter(
      (result) => result.passed,
    ).length;
    if (report.passedTasks !== observedPassedTasks) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["passedTasks"],
        message: "Acceptance passedTasks must equal the passing result count.",
      });
    }
    if (report.passed && observedPassedTasks !== report.results.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["passed"],
        message: "A passing acceptance report cannot contain a failed task.",
      });
    }
    if (Date.parse(report.completedAt) < Date.parse(report.startedAt)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["completedAt"],
        message: "Acceptance completion time cannot precede its start time.",
      });
    }
  });

export type AcceptanceReport = z.infer<typeof AcceptanceReportSchema>;

export const AcceptanceRegressionThresholdsSchema = z.object({
  maxToolRunsPerSuccessIncreaseRate: z.number().finite().min(0).max(10).optional(),
  maxCostPerSuccessIncreaseRate: z.number().finite().min(0).max(10).optional(),
  maxCompletionRateDrop: z.number().finite().min(0).max(1).prefault(0),
  maxVerificationPassRateDrop: z.number().finite().min(0).max(1).prefault(0),
  maxCrashOrAbortRateIncrease: z.number().finite().min(0).max(1).prefault(0),
  maxMedianDurationIncreaseRate: z
    .number()
    .finite()
    .min(0)
    .max(10)
    .prefault(0.25),
  maxToolFailuresIncrease: z.number().int().nonnegative().prefault(0),
  maxApprovalRequestsIncrease: z.number().int().nonnegative().prefault(0),
});

export type AcceptanceRegressionThresholds = z.input<
  typeof AcceptanceRegressionThresholdsSchema
>;

export interface AcceptanceComparison {
  readonly baselineRunId: string;
  readonly compatible: boolean;
  readonly passed: boolean;
  readonly findings: readonly string[];
  readonly regressedTasks: readonly string[];
  readonly deltas: {
    readonly costPerSuccessUsd: number | null;
    readonly firstPassRate: number | null;
    readonly firstRepairRate: number | null;
    readonly toolRunsPerSuccess: number | null;
    readonly completionRate: number;
    readonly verificationPassRate: number;
    readonly crashOrAbortRate: number;
    readonly medianDurationIncreaseRate: number | null;
    readonly toolFailures: number;
    readonly approvalRequests: number;
  };
}

/** Compare equivalent acceptance runs without hiding task-level regressions. */
export function compareAcceptanceReports(
  currentInput: AcceptanceReport,
  baselineInput: AcceptanceReport,
  thresholdInput: AcceptanceRegressionThresholds = {},
): AcceptanceComparison {
  const current = AcceptanceReportSchema.parse(currentInput);
  const baseline = AcceptanceReportSchema.parse(baselineInput);
  const thresholds = AcceptanceRegressionThresholdsSchema.parse(thresholdInput);
  const findings: string[] = [];

  if (current.suite !== baseline.suite) findings.push("incompatible:suite");
  if (current.suiteMetadata.version !== baseline.suiteMetadata.version) {
    findings.push("incompatible:suite_version");
  }
  if (
    current.suiteMetadata.fixtureHash !== baseline.suiteMetadata.fixtureHash
  ) {
    findings.push("incompatible:fixture_hash");
  }

  if (current.suiteMetadata.definitionHash !== baseline.suiteMetadata.definitionHash)
    findings.push("incompatible:task_definition");
  const currentByTask = new Map(
    current.results.map((result) => [result.taskId, result]),
  );
  const baselineTaskIds = baseline.results
    .map((result) => result.taskId)
    .sort();
  const currentTaskIds = current.results.map((result) => result.taskId).sort();
  if (baselineTaskIds.join("\0") !== currentTaskIds.join("\0")) {
    findings.push("incompatible:task_set");
  }
  const regressedTasks = baseline.results
    .filter(
      (result) => result.passed && !currentByTask.get(result.taskId)?.passed,
    )
    .map((result) => result.taskId)
    .sort();
  findings.push(...regressedTasks.map((taskId) => `task_regressed:${taskId}`));

  const now = current.summary.efficiency, prior = baseline.summary.efficiency;
  const delta = (a?: number | null, b?: number | null) =>
    a == null || b == null ? null : Number((a - b).toFixed(12));
  for (
    const [metric, key, limit] of [
      ["cost_per_success", "costPerSuccessUsd", thresholds.maxCostPerSuccessIncreaseRate],
      ["tools_per_success", "toolRunsPerSuccess", thresholds.maxToolRunsPerSuccessIncreaseRate],
    ] as const
  ) {
    if (limit === undefined) continue;
    const a = now?.[key], b = prior?.[key];
    if (a == null || b == null) findings.push(metric + "_unavailable");
    else if (a > b * (1 + limit) + 1e-12)
      findings.push(metric + "_increase:" + a + ">" + b + "*" + (1 + limit));
  }
  const deltas = {
    costPerSuccessUsd: delta(now?.costPerSuccessUsd, prior?.costPerSuccessUsd),
    toolRunsPerSuccess: delta(now?.toolRunsPerSuccess, prior?.toolRunsPerSuccess),
    firstPassRate: delta(now?.firstPassRate, prior?.firstPassRate),
    firstRepairRate: delta(now?.firstRepairRate, prior?.firstRepairRate),
    completionRate: roundRate(
      current.summary.completionRate - baseline.summary.completionRate,
    ),
    verificationPassRate: roundRate(
      current.summary.verificationPassRate
        - baseline.summary.verificationPassRate,
    ),
    crashOrAbortRate: roundRate(
      current.summary.crashOrAbortRate - baseline.summary.crashOrAbortRate,
    ),
    medianDurationIncreaseRate: baseline.summary.medianDurationMs > 0
      ? roundRate(
        current.summary.medianDurationMs
            / baseline.summary.medianDurationMs
          - 1,
      )
      : null,
    toolFailures: current.summary.totalToolFailures - baseline.summary.totalToolFailures,
    approvalRequests: current.summary.totalApprovalRequests
      - baseline.summary.totalApprovalRequests,
  };

  addRateFinding(
    findings,
    "completion_rate_drop",
    -deltas.completionRate,
    thresholds.maxCompletionRateDrop,
  );
  addRateFinding(
    findings,
    "verification_pass_rate_drop",
    -deltas.verificationPassRate,
    thresholds.maxVerificationPassRateDrop,
  );
  addRateFinding(
    findings,
    "crash_or_abort_rate_increase",
    deltas.crashOrAbortRate,
    thresholds.maxCrashOrAbortRateIncrease,
  );
  if (
    deltas.medianDurationIncreaseRate !== null
    && deltas.medianDurationIncreaseRate > thresholds.maxMedianDurationIncreaseRate
  ) {
    findings.push(
      `median_duration_increase:${deltas.medianDurationIncreaseRate}>${thresholds.maxMedianDurationIncreaseRate}`,
    );
  }
  if (deltas.toolFailures > thresholds.maxToolFailuresIncrease) {
    findings.push(
      `tool_failures_increase:${deltas.toolFailures}>${thresholds.maxToolFailuresIncrease}`,
    );
  }
  if (deltas.approvalRequests > thresholds.maxApprovalRequestsIncrease) {
    findings.push(
      `approval_requests_increase:${deltas.approvalRequests}>${thresholds.maxApprovalRequestsIncrease}`,
    );
  }

  const compatible = !findings.some((finding) => finding.startsWith("incompatible:"));
  return {
    baselineRunId: baseline.runId,
    compatible,
    passed: compatible && findings.length === 0,
    findings: Object.freeze(findings),
    regressedTasks: Object.freeze(regressedTasks),
    deltas,
  };
}

function addRateFinding(
  findings: string[],
  name: string,
  actual: number,
  allowed: number,
): void {
  if (actual > allowed)
    findings.push(`${name}:${roundRate(actual)}>${allowed}`);
}

function roundRate(value: number): number {
  return Number(value.toFixed(6));
}

/** Pool repeated runs at task level. Retain failures, including runs with no successes. */
export function aggregateAcceptanceReports(inputs: AcceptanceReport[]) {
  const reports = z.array(AcceptanceReportSchema).min(1).max(100).parse(inputs);
  const first = reports[0];
  if (!first.suiteMetadata.definitionHash)
    throw Error("History requires reports with task definitions.");
  const seen = new Set<string>();
  const modelSelection = (report: AcceptanceReport) =>
    report.results.map(r => [r.taskId, r.requestedProvider, r.requestedModel] as const).sort((
      [a],
      [b],
    ) => a.localeCompare(b, "en"));
  const selection = modelSelection(first);
  for (const report of reports) {
    if (seen.has(report.runId)) throw Error("Duplicate evaluation run: " + report.runId);
    seen.add(report.runId);
    if (
      !compareAcceptanceReports(report, first).compatible
      || !isDeepStrictEqual(selection, modelSelection(report))
    )
      throw Error("Incompatible evaluation history: " + report.runId);
  }
  const results = reports.flatMap(report => report.results);
  return {
    schemaVersion: 1,
    suite: first.suite,
    suiteMetadata: first.suiteMetadata,
    runIds: [...seen],
    totalTasks: results.length,
    passedTasks: results.filter(r => r.passed).length,
    summary: buildAcceptanceSummary(results),
    tasks: first.results.map(({ taskId, requestedModel, requestedProvider }) => ({
      taskId,
      requestedProvider,
      requestedModel,
      summary: buildAcceptanceSummary(results.filter(result => result.taskId === taskId)),
    })),
  };
}
