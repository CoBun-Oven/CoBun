import { buildAcceptanceSummary } from "./AcceptanceMetrics.js";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
  AcceptanceReportSchema,
  compareAcceptanceReports,
  aggregateAcceptanceReports,
  type AcceptanceReport,
} from "./AcceptanceComparison.js";

function report(overrides: {
  runId: string;
  passed?: boolean;
  duration?: number;
  taskId?: string;
  suite?: string;
  suiteVersion?: string;
  toolFailures?: number;
}): AcceptanceReport {
  const passed = overrides.passed ?? true;
  return {
    schemaVersion: 1,
    runId: overrides.runId,
    suite: overrides.suite ?? "offline coding",
    suiteMetadata: {
      version: overrides.suiteVersion ?? "1",
      deterministic: true,
      tags: ["offline"],
      fixtureHash: "a".repeat(64),
      fixturePaths: ["evals/fixtures/offline"],
    },
    startedAt: "2026-08-20T00:00:00.000Z",
    completedAt: "2026-08-20T00:00:01.000Z",
    passed,
    passedTasks: passed ? 1 : 0,
    totalTasks: 1,
    summary: {
      completionRate: passed ? 1 : 0,
      verificationPassRate: passed ? 1 : 0,
      crashOrAbortRate: passed ? 0 : 1,
      medianDurationMs: overrides.duration ?? 100,
      totalInputTokens: 10,
      totalOutputTokens: 5,
      totalCacheReadTokens: 0,
      totalApprovalRequests: 0,
      totalToolFailures: overrides.toolFailures ?? 0,
      unintendedFileChangeFindings: 0,
    },
    results: [
      {
        taskId: overrides.taskId ?? "repair",
        passed,
        agentStatus: passed ? "completed" : "failed",
        durationMs: overrides.duration ?? 100,
        resolvedModels: ["fixture-model"],
        changedFiles: [],
        checks: [{ name: "suite", passed, durationMs: 10, summary: "" }],
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheHitRate: 0,
          costUsd: 0.01,
          costKnown: true,
        },
        reliability: {
          attempts: 1,
          toolRuns: 3,
          toolFailures: overrides.toolFailures ?? 0,
          deniedTools: 0,
          approvalRequests: 0,
          compactions: 0,
          resumedCount: 0,
          verificationRuns: 1,
          verificationHistory: [passed],
          checkpoints: 0,
        },
        failureReasons: passed ? [] : ["agent_failed"],
      },
    ],
  };
}

describe("acceptance report comparison", () => {
  it("passes an equivalent run within the duration tolerance", () => {
    const baseline = report({ runId: "baseline", duration: 100 });
    const current = report({ runId: "current", duration: 120 });

    expect(compareAcceptanceReports(current, baseline)).toMatchObject({
      compatible: true,
      passed: true,
      findings: [],
      deltas: { medianDurationIncreaseRate: 0.2 },
    });
  });

  it("reports task, aggregate, reliability, and duration regressions", () => {
    const baseline = report({ runId: "baseline", duration: 100 });
    const current = report({
      runId: "current",
      passed: false,
      duration: 140,
      toolFailures: 2,
    });

    const comparison = compareAcceptanceReports(current, baseline);

    expect(comparison.passed).toBe(false);
    expect(comparison.regressedTasks).toEqual(["repair"]);
    expect(comparison.findings).toEqual(
      expect.arrayContaining([
        "task_regressed:repair",
        "completion_rate_drop:1>0",
        "verification_pass_rate_drop:1>0",
        "crash_or_abort_rate_increase:1>0",
        "median_duration_increase:0.4>0.25",
        "tool_failures_increase:2>0",
      ]),
    );
  });

  it("fails closed for a different suite version or task set", () => {
    const comparison = compareAcceptanceReports(
      report({ runId: "current", taskId: "new-task", suiteVersion: "2" }),
      report({ runId: "baseline" }),
    );

    expect(comparison.compatible).toBe(false);
    expect(comparison.findings).toEqual(
      expect.arrayContaining([
        "incompatible:suite_version",
        "incompatible:task_set",
      ]),
    );
  });

  it("counts unrepaired attempts and includes failed task spend and tools per success", () => {
    const repaired = report({ runId: "a" }).results[0];
    repaired.reliability!.verificationHistory = [false, true];
    const failed = report({ runId: "b", passed: false }).results[0];
    const initial = report({ runId: "c" }).results[0];
    repaired.reliability!.resumedCount = 2;
    failed.reliability!.resumedCount = 1;
    repaired.usage!.cacheReadTokens = 6;
    expect(buildAcceptanceSummary([repaired, failed, initial]).delivery).toEqual({
      resumedTasks: 2,
      recoveredTasks: 1,
      recoveryRate: 0.5,
      tokensPerSuccess: 22.5,
      totalDurationMs: 300,
      weightedCacheRate: 0.2,
    });
    expect(
      buildAcceptanceSummary([{ ...failed, usage: undefined, reliability: undefined }]).delivery,
    ).toMatchObject({
      recoveredTasks: null,
      resumedTasks: null,
      tokensPerSuccess: null,
      weightedCacheRate: null,
      recoveryRate: null,
    });
    expect(buildAcceptanceSummary([repaired, failed, initial]).efficiency).toMatchObject({
      verifiedTasks: 3,
      firstPassTasks: 1,
      firstPassRate: 1 / 3,
      repairTasks: 2,
      firstRepairTasks: 1,
      firstRepairRate: 0.5,
      totalToolRuns: 9,
      toolRunsPerSuccess: 4.5,
      tasksWithKnownCost: 3,
      totalCostUsd: 0.03,
      costPerSuccessUsd: 0.015,
    });
    expect(buildAcceptanceSummary([failed]).efficiency).toMatchObject({
      firstRepairRate: 0,
      costPerSuccessUsd: null,
      toolRunsPerSuccess: null,
    });
    failed.usage!.pendingCostUsd = 0.1;
    expect(buildAcceptanceSummary([initial, failed]).efficiency).toMatchObject({
      tasksWithKnownCost: 1,
      totalCostUsd: null,
      costPerSuccessUsd: null,
    });
  });

  it("checks the cost ceiling even when the prior cost was zero or usage is missing", () => {
    const baseline = report({ runId: "old" });
    const current = report({ runId: "new" });
    const compare = () => {
      for (const value of [current, baseline])
        value.summary = buildAcceptanceSummary(value.results);
      return compareAcceptanceReports(current, baseline, { maxCostPerSuccessIncreaseRate: 0.2 });
    };
    current.results[0].usage!.costUsd = 0.012;
    expect(compare().passed).toBe(true);
    baseline.results[0].usage!.costUsd = 0;
    expect(compare().passed).toBe(false);
    current.results[0].usage!.costKnown = false;
    expect(compare().findings).toContain("cost_per_success_unavailable");
  });

  it("rejects altered definitions, forged efficiency and inconsistent verification counts", () => {
    const baseline = report({ runId: "old" });
    const current = report({ runId: "new" });
    current.suiteMetadata.definitionHash = "a".repeat(64);
    current.summary = buildAcceptanceSummary(current.results);
    expect(compareAcceptanceReports(current, baseline).findings).toContain(
      "incompatible:task_definition",
    );
    current.summary.efficiency!.totalCostUsd = 0;
    expect(() => AcceptanceReportSchema.parse(current)).toThrow(/summary/);
    baseline.results[0].reliability!.verificationRuns = 2;
    expect(() => AcceptanceReportSchema.parse(baseline)).toThrow(/attempt history/);
  });

  it("pools failures without double counting a run or mixing model selections", () => {
    const a = report({ runId: "failed", passed: false }), b = report({ runId: "completed" });
    for (const r of [a, b]) {
      r.suiteMetadata.definitionHash = "b".repeat(64);
      r.summary = buildAcceptanceSummary(r.results);
    }
    expect(aggregateAcceptanceReports([a, b])).toMatchObject({
      totalTasks: 2,
      passedTasks: 1,
      summary: {
        completionRate: 0.5,
        efficiency: { costPerSuccessUsd: 0.02, toolRunsPerSuccess: 6 },
      },
    });
    expect(() => aggregateAcceptanceReports([a, a])).toThrow(/Duplicate/);
    b.results[0].requestedModel = "different";
    expect(() => aggregateAcceptanceReports([a, b])).toThrow(/Incompatible/);
  });

  it("checks tool efficiency when costs cannot be compared", () => {
    const a = report({ runId: "before" }), b = report({ runId: "after" });
    b.results[0].reliability!.toolRuns = 4;
    for (const r of [a, b]) r.summary = buildAcceptanceSummary(r.results);
    expect(compareAcceptanceReports(b, a, { maxToolRunsPerSuccessIncreaseRate: 0 }).passed).toBe(
      false,
    );
    expect(compareAcceptanceReports(b, a, { maxToolRunsPerSuccessIncreaseRate: 0.5 }).passed).toBe(
      true,
    );
  });

  it("rejects inconsistent or duplicate report evidence", () => {
    const baseline = report({ runId: "baseline" });
    expect(() => AcceptanceReportSchema.parse({ ...baseline, passedTasks: 0 })).toThrow(
      /passedTasks/,
    );
    expect(() =>
      AcceptanceReportSchema.parse({
        ...baseline,
        totalTasks: 2,
        results: [baseline.results[0], baseline.results[0]],
      })
    ).toThrow(/Duplicate acceptance result task id/);
    expect(() =>
      AcceptanceReportSchema.parse({
        ...baseline,
        completedAt: "2026-08-19T23:59:59.000Z",
      })
    ).toThrow(/cannot precede/);
  });
});
