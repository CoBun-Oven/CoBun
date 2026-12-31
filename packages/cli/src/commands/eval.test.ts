import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterEach, describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
  buildAcceptanceSummary,
  computeAcceptanceFixtureHash,
  loadAcceptanceReport,
  loadAcceptanceSuite,
  writeAcceptanceVerificationContract,
} from "./eval.js";
import type { AcceptanceTaskResult } from "@cobun-oven/core";

describe("eval command suite boundary", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("loads a bounded YAML acceptance suite", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-eval-suite-"));
    roots.push(cwd);
    writeFileSync(
      join(cwd, "suite.yaml"),
      [
        "schemaVersion: 1",
        "name: smoke",
        "tasks:",
        "  - id: inspect",
        "    prompt: Inspect the project.",
      ].join("\n"),
      "utf8",
    );

    expect(loadAcceptanceSuite(cwd, "suite.yaml")).toMatchObject({
      name: "smoke",
      metadata: { version: "1", deterministic: true, tags: [] },
      tasks: [{ id: "inspect", mode: "single", verification: [] }],
    });
  });

  it("keeps the checked-in cross-language baseline schema-valid", () => {
    const suite = loadAcceptanceSuite(process.cwd(), "evals/deepseek-v4.yaml");

    expect(suite.tasks).toHaveLength(8);
    expect(suite.metadata).toMatchObject({
      version: "2026-08-15",
      deterministic: true,
      tags: ["deepseek", "coding", "cross-language"],
      fixturePaths: ["evals/fixtures"],
      fixtureHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(suite.tasks.map((task) => task.id)).toEqual(
      expect.arrayContaining([
        "repair-python-unit-conversion",
        "harden-path-boundary",
        "repair-async-cancellation",
        "migrate-session-schema",
        "migrate-batch-normalization-api",
        "resolve-calculator-conflict",
      ]),
    );
  });

  it("hashes declared fixture content and rejects sensitive trees", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-eval-fixtures-"));
    roots.push(cwd);
    mkdirSync(join(cwd, "fixtures"));
    writeFileSync(join(cwd, "fixtures", "SPEC.md"), "first", "utf8");
    const first = computeAcceptanceFixtureHash(cwd, ["fixtures"]);
    writeFileSync(join(cwd, "fixtures", "SPEC.md"), "second", "utf8");
    const second = computeAcceptanceFixtureHash(cwd, ["fixtures"]);

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).not.toBe(first);
    writeFileSync(join(cwd, "fixtures", ".env"), "TOKEN=test", "utf8");
    expect(() => computeAcceptanceFixtureHash(cwd, ["fixtures"])).toThrow(
      /sensitive or generated/,
    );
  });

  it("materializes reviewed commands as an isolated verification contract", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-eval-contract-"));
    roots.push(cwd);
    const suite = loadAcceptanceSuite(process.cwd(), "evals/deepseek-v4.yaml");
    const task = suite.tasks[0];

    const contractPath = writeAcceptanceVerificationContract(cwd, task);

    expect(resolve(contractPath!)).toBe(
      resolve(cwd, ".cobun", "verification.json"),
    );
    expect(JSON.parse(readFileSync(contractPath!, "utf8"))).toEqual({
      suites: {
        "01-invoice verifier": "node evals/fixtures/invoice-rounding/verify.mjs",
      },
      requireChanges: true,
      maxRepairAttempts: 3,
    });
  });

  it("does not create a contract for observation-only acceptance tasks", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-eval-no-contract-"));
    roots.push(cwd);
    const suite = loadAcceptanceSuite(cwd, createReadOnlySuite(cwd));

    expect(
      writeAcceptanceVerificationContract(cwd, suite.tasks[0]),
    ).toBeUndefined();
  });

  it("rejects traversal and symbolic-link suite files", () => {
    const parent = mkdtempSync(join(tmpdir(), "cobun-eval-parent-"));
    const cwd = join(parent, "workspace");
    roots.push(parent);
    mkdirSync(cwd);
    writeFileSync(join(parent, "outside.yaml"), "schemaVersion: 1", "utf8");
    expect(() => loadAcceptanceSuite(cwd, "../outside.yaml")).toThrow(
      /workspace boundary/,
    );

    try {
      symlinkSync(join(parent, "outside.yaml"), join(cwd, "linked.yaml"));
    } catch {
      return;
    }
    expect(() => loadAcceptanceSuite(cwd, "linked.yaml")).toThrow(
      /real file|workspace boundary/,
    );
  });

  it("loads a bounded baseline report and rejects links or future schemas", () => {
    const parent = mkdtempSync(join(tmpdir(), "cobun-eval-report-"));
    const cwd = join(parent, "workspace");
    roots.push(parent);
    mkdirSync(cwd);
    const reportPath = join(cwd, "baseline.json");
    const report = createAcceptanceReport();
    writeFileSync(reportPath, JSON.stringify(report), "utf8");

    expect(loadAcceptanceReport(cwd, "baseline.json")).toMatchObject({
      runId: "baseline",
      suite: "offline",
      passed: true,
    });

    writeFileSync(
      join(cwd, "future.json"),
      JSON.stringify({ ...report, schemaVersion: 2 }),
      "utf8",
    );
    expect(() => loadAcceptanceReport(cwd, "future.json")).toThrow();

    try {
      symlinkSync(reportPath, join(cwd, "linked-report.json"));
    } catch {
      return;
    }
    expect(() => loadAcceptanceReport(cwd, "linked-report.json")).toThrow(
      /real file/,
    );
  });

  it("aggregates completion, reliability, and unintended-change evidence", () => {
    const results = [
      {
        passed: true,
        agentStatus: "completed",
        durationMs: 100,
        checks: [{ passed: true }],
        usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 5 },
        reliability: { approvalRequests: 1, toolFailures: 0 },
        failureReasons: [],
      },
      {
        passed: false,
        agentStatus: "aborted",
        durationMs: 300,
        checks: [{ passed: false }],
        usage: { inputTokens: 20, outputTokens: 6, cacheReadTokens: 2 },
        reliability: { approvalRequests: 2, toolFailures: 1 },
        failureReasons: ["forbidden_file_changed:.env"],
      },
    ] as unknown as AcceptanceTaskResult[];

    expect(buildAcceptanceSummary(results)).toMatchObject({
      completionRate: 0.5,
      verificationPassRate: 0.5,
      crashOrAbortRate: 0.5,
      medianDurationMs: 200,
      totalInputTokens: 30,
      totalOutputTokens: 10,
      totalCacheReadTokens: 7,
      totalApprovalRequests: 3,
      totalToolFailures: 1,
      unintendedFileChangeFindings: 1,
    });
  });
});

function createReadOnlySuite(cwd: string): string {
  const fileName = "read-only.yaml";
  writeFileSync(
    join(cwd, fileName),
    [
      "schemaVersion: 1",
      "name: read-only",
      "tasks:",
      "  - id: inspect",
      "    prompt: Inspect the project.",
    ].join("\n"),
    "utf8",
  );
  return fileName;
}

function createAcceptanceReport() {
  return {
    schemaVersion: 1,
    runId: "baseline",
    suite: "offline",
    suiteMetadata: {
      version: "1",
      deterministic: true,
      tags: ["offline"],
      fixtureHash: "a".repeat(64),
      fixturePaths: ["fixtures"],
    },
    startedAt: "2026-08-20T00:00:00.000Z",
    completedAt: "2026-08-20T00:00:01.000Z",
    passed: true,
    passedTasks: 1,
    totalTasks: 1,
    summary: {
      completionRate: 1,
      verificationPassRate: 0,
      crashOrAbortRate: 0,
      medianDurationMs: 100,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalApprovalRequests: 0,
      totalToolFailures: 0,
      unintendedFileChangeFindings: 0,
    },
    results: [
      {
        taskId: "repair",
        passed: true,
        agentStatus: "completed",
        durationMs: 100,
        resolvedModels: ["fixture-model"],
        changedFiles: [],
        checks: [],
        failureReasons: [],
      },
    ],
  };
}
