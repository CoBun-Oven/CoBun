import { DATA_DIRECTORY_NAME } from "@cobun-oven/shared";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { basename, dirname, join, relative, resolve } from "path";
import { createHash, randomUUID } from "crypto";

import {
  AcceptanceSuiteSchema,
  AcceptanceReportSchema,
  compareAcceptanceReports,
  VerificationContractSchema,
  scoreAcceptanceTask,
  type AcceptanceCheckResult,
  type AcceptanceSuite,
  type AcceptanceTaskResult,
  type AcceptanceUsage,
  type AcceptanceReliability,
  type AcceptanceComparison,
  type AcceptanceReport,
  buildAcceptanceSummary,
  collectAcceptanceEvidence,
} from "@cobun-oven/core";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { WorktreeManager, type WorktreeSession } from "@cobun-oven/sandbox";
import {
  runForegroundProcess,
  buildSanitizedChildEnvironment,
  compileChangedFilePattern,
  readBoundedRegularFile,
  readBoundedRegularFileBuffer,
  redactSecrets,
  resolveSafePath,
} from "@cobun-oven/shared";
import picocolors from "picocolors";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { runAgent } from "./run.js";

const MAX_SUITE_BYTES = 1024 * 1024;
const MAX_REPORT_BYTES = 4 * 1024 * 1024;
const MAX_FIXTURE_FILES = 10_000;
const MAX_FIXTURE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FIXTURE_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_VERIFICATION_OUTPUT = 4000;

const EvalOptionsSchema = z.object({
  provider: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  task: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
    .optional(),
  allowCommands: z.boolean().prefault(false),
  json: z.boolean().prefault(false),
  baseline: z.string().trim().min(1).max(4096).optional(),
  maxToolRegressionPercent: z.coerce.number().finite().min(0).max(1000).optional(),
  maxCostRegressionPercent: z.coerce.number().finite().min(0).max(1000).optional(),
  maxDurationRegressionPercent: z.coerce
    .number()
    .finite()
    .min(0)
    .max(1000)
    .prefault(25),
});

export type EvalOptions = z.input<typeof EvalOptionsSchema>;

interface EvaluationReport extends AcceptanceReport {
  comparison?: AcceptanceComparison;
}

/** Run a task-level acceptance suite in disposable Git worktrees. */
export async function runEval(
  cwd: string,
  suiteFile: string,
  options: EvalOptions = {},
): Promise<EvaluationReport> {
  return evaluateAcceptanceSuite(
    cwd,
    loadAcceptanceSuite(cwd, suiteFile),
    options,
    runEvaluationAgent,
  );
}

type EvaluationTask = AcceptanceSuite["tasks"][number];
type TaskExecutor = (
  cwd: string,
  task: EvaluationTask,
  value: z.output<typeof EvalOptionsSchema>,
) => ReturnType<typeof runAgent>;

const runEvaluationAgent: TaskExecutor = (cwd, task, value) => {
  return runAgent(
    cwd,
    task.prompt,
    {
      ...(task.provider ? { provider: { default: task.provider } } : {}),
      ...(task.model
        ? {
          models: {
            default: task.model,
            fast: task.model,
            planner: task.model,
            coder: task.model,
            reviewer: task.model,
            summarizer: task.model,
          },
        }
        : {}),
      autoCommit: false,
      session: { store: "jsonl", path: DEFAULT_CONFIG.session.path },
      ...(task.verification.length ? { context: { autoRepair: true } } : {}),
      permissions: {
        ...DEFAULT_CONFIG.permissions,
        mode: "auto",
        requireApprovalForWrite: false,
        requireApprovalForBash: !value.allowCommands,
      },
      security: {
        ...DEFAULT_CONFIG.security,
        // The suite commands were explicitly reviewed and authorized by
        // --allow-commands, and execute only in this disposable worktree.
        trustProjectExecutables: value.allowCommands,
      },
      agent: {
        ...DEFAULT_CONFIG.agent,
        // Acceptance tasks commonly include implementation plus their
        // verification-repair loop. Keep them bounded, but do not inherit
        // the shorter conversational default that truncates long Skills.
        maxIterations: 50,
      },
    },
    task.mode === "multi",
    {
      nonInteractive: true,
      maxBudgetUsd: task.limits?.maxCostUsd,
      maxTurns: task.limits?.maxAttempts,
      // Eval already has explicit task, iteration, cost, worktree, and
      // verification bounds. Periodic UI prompts would otherwise abort
      // every long acceptance task without weakening tool approvals.
      autoContinueRunaway: true,
    },
  );
};

/** Run the same isolation, verification and scoring pipeline with a live or scripted agent. */
export async function evaluateAcceptanceSuite(
  cwd: string,
  suite: AcceptanceSuite,
  options: EvalOptions,
  execute: TaskExecutor,
  reportRoot = cwd,
  onReport = printEvaluationReport,
): Promise<EvaluationReport> {
  const value = EvalOptionsSchema.parse(options);
  const selected = value.task
    ? suite.tasks.filter((task) => task.id === value.task)
    : suite.tasks;
  const tasks = selected.map(task => ({
    ...task,
    provider: value.provider ?? task.provider,
    model: value.model ?? task.model,
    limits: suite.defaultLimits || task.limits
      ? { ...suite.defaultLimits, ...task.limits }
      : undefined,
  }));
  if (tasks.length === 0) {
    throw new Error(`Acceptance task not found: ${value.task}`);
  }
  if (
    !value.allowCommands
    && tasks.some((task) => task.verification.length > 0)
  ) {
    throw new Error(
      "This suite contains verification commands. Re-run with --allow-commands after reviewing the suite.",
    );
  }
  const definitionHash = createHash("sha256").update(JSON.stringify(
    tasks.map(task => ({
      id: task.id,
      prompt: task.prompt,
      mode: task.mode,
      verification: task.verification,
      requiredChangedFiles: task.requiredChangedFiles,
      forbiddenChangedFiles: task.forbiddenChangedFiles,
      maxChangedFiles: task.maxChangedFiles,
      limits: task.limits,
    })).sort((a, b) => a.id.localeCompare(b.id, "en")),
  )).digest("hex");
  const baseline = value.baseline ? loadAcceptanceReport(reportRoot, value.baseline) : undefined;
  if (
    baseline
    && (baseline.suite !== suite.name || baseline.suiteMetadata.version !== suite.metadata.version
      || baseline.suiteMetadata.fixtureHash !== suite.metadata.fixtureHash
      || baseline.suiteMetadata.definitionHash !== definitionHash
      || baseline.results.map(r => r.taskId).sort().join("\0")
        !== tasks.map(task => task.id).sort().join("\0"))
  ) {
    throw Error(
      "Incompatible evaluation baseline. Generate a fresh baseline with the same suite, fixtures and task definitions.",
    );
  }
  if (
    value.maxCostRegressionPercent !== undefined
    && baseline?.summary.efficiency?.costPerSuccessUsd == null
  ) {
    throw Error("Cost regression checks require --baseline with known cost per successful task.");
  }
  if (
    value.maxToolRegressionPercent !== undefined
    && baseline?.summary.efficiency?.toolRunsPerSuccess == null
  )
    throw Error(
      "Tool regression checks require --baseline with known tool runs per successful task.",
    );
  if (baseline) {
    for (const result of baseline.results) {
      const task = tasks.find(t => t.id === result.taskId)!;
      if (scoreAcceptanceTask({ ...result, task }).passed !== result.passed)
        throw Error("Baseline result does not match the task criteria: " + result.taskId);
    }
  }
  const worktrees = new WorktreeManager(cwd);
  if (!worktrees.isGitRepo()) {
    throw new Error("CoBun eval requires a Git repository for task isolation.");
  }

  const startedAt = new Date();
  const runId = `eval-${startedAt.toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const results: AcceptanceTaskResult[] = [];
  for (const task of tasks) {
    if (!value.json) {
      console.log(picocolors.cyan(`● Evaluating ${task.id}...`));
    }
    let worktree: WorktreeSession | undefined;
    const taskStartedAt = Date.now();
    let changedFiles: string[] = [];
    let usage: AcceptanceUsage | undefined;
    let reliability: AcceptanceReliability | undefined;
    try {
      if (task.limits?.maxCostUsd === 0 || task.limits?.maxAttempts === 0)
        throw Error("Task has no available model budget.");
      worktree = worktrees.createWorktree(
        ("eval-" + randomUUID().slice(0, 8) + "-" + task.id).slice(0, 60),
        { snapshotWorkingTree: true },
      );
      if (
        suite.metadata.fixturePaths.length
        && computeAcceptanceFixtureHash(worktree.path, suite.metadata.fixturePaths)
          !== suite.metadata.fixtureHash
      ) throw Error("Evaluation fixtures changed during snapshot.");
      if (value.allowCommands) {
        writeAcceptanceVerificationContract(worktree.path, task);
      }
      const outcome = await execute(worktree.path, task, value);
      const sessionId = task.mode === "single" ? outcome?.sessionId || undefined : undefined;
      let resolvedModels: string[] = [];
      let traceFile: string | undefined;
      if (outcome && (sessionId || outcome.agentRunId)) {
        const evidence = collectAcceptanceEvidence(worktree.path, task.mode, outcome);
        ({ usage, reliability, resolvedModels } = evidence);
        traceFile = writeEvaluationTrace(reportRoot, runId, task.id, evidence.trace);
      } else if (task.mode === "multi" && outcome?.status === "completed") {
        throw Error("Missing orchestrated run identifier.");
      }
      changedFiles = worktrees.listChangedFiles(worktree);
      const forbidden = task.forbiddenChangedFiles.some(pattern =>
        changedFiles.some(compileChangedFilePattern(pattern))
      );
      const checks = value.allowCommands && !forbidden
        ? await runVerificationChecks(worktree.path, task.verification)
        : [];
      changedFiles = [...new Set([...changedFiles, ...worktrees.listChangedFiles(worktree)])]
        .sort();
      results.push(
        scoreAcceptanceTask({
          task,
          agentError: outcome?.status === "failed"
            ? safeSummary(outcome.error.code + " " + outcome.error.message)
            : outcome?.status === "aborted"
            ? safeSummary(outcome.message)
            : undefined,
          agentStatus: outcome?.status || "failed",
          durationMs: Date.now() - taskStartedAt,
          changedFiles,
          checks,
          resolvedModels,
          usage,
          reliability,
          sessionId,
          agentRunId: outcome?.agentRunId,
          traceFile,
        }),
      );
    } catch (error: unknown) {
      results.push(
        scoreAcceptanceTask({
          task,
          agentStatus: "failed",
          agentError: safeSummary(error),
          durationMs: Date.now() - taskStartedAt,
          changedFiles,
          usage,
          reliability,
          checks: [
            {
              name: "cobun_eval_runtime",
              passed: false,
              durationMs: Date.now() - taskStartedAt,
              summary: safeSummary(error),
            },
          ],
        }),
      );
    } finally {
      if (worktree) worktrees.discardWorktree(worktree);
    }
  }

  const passedTasks = results.filter((result) => result.passed).length;
  const report: EvaluationReport = {
    schemaVersion: 1,
    runId,
    suite: suite.name,
    suiteMetadata: { ...suite.metadata, definitionHash },
    startedAt: startedAt.toISOString(),
    completedAt: new Date().toISOString(),
    passed: passedTasks === results.length,
    passedTasks,
    totalTasks: results.length,
    summary: buildAcceptanceSummary(results),
    results,
  };
  if (baseline) {
    report.comparison = compareAcceptanceReports(report, baseline, {
      maxToolRunsPerSuccessIncreaseRate: value.maxToolRegressionPercent === undefined
        ? undefined
        : value.maxToolRegressionPercent / 100,
      maxCostPerSuccessIncreaseRate: value.maxCostRegressionPercent === undefined
        ? undefined
        : value.maxCostRegressionPercent / 100,
      maxMedianDurationIncreaseRate: value.maxDurationRegressionPercent / 100,
    });
    report.passed = report.passed && report.comparison.passed;
  }
  AcceptanceReportSchema.parse(report);
  const reportPath = writeEvaluationReport(reportRoot, runId, report);
  onReport(report, reportPath, value.json);
  return report;
}

function printEvaluationReport(report: EvaluationReport, reportPath: string, json: boolean): void {
  const { passedTasks, results } = report;
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      report.passed
        ? picocolors.green(
          `✔ Acceptance passed: ${passedTasks}/${results.length} tasks.`,
        )
        : picocolors.red(
          `✖ Acceptance failed: ${passedTasks}/${results.length} tasks passed.`,
        ),
    );
    const efficiency = report.summary.efficiency;
    if (efficiency)
      console.log(picocolors.gray([
        "First pass " + efficiency.firstPassTasks + "/" + efficiency.verifiedTasks,
        "First repair " + efficiency.firstRepairTasks + "/" + efficiency.repairTasks,
        "Tools/success " + (efficiency.toolRunsPerSuccess?.toFixed(2) ?? "n/a"),
        "USD/success " + (efficiency.costPerSuccessUsd?.toFixed(8) ?? "n/a"),
      ].join(" • ")));
    const delivery = report.summary.delivery;
    if (delivery)
      console.log(picocolors.gray([
        "Resumed successes "
        + (delivery.resumedTasks ? delivery.recoveredTasks + "/" + delivery.resumedTasks : "n/a"),
        "Tokens/success " + (delivery.tokensPerSuccess?.toFixed(0) ?? "n/a"),
        "Cache "
        + (delivery.weightedCacheRate === null
          ? "n/a"
          : (delivery.weightedCacheRate * 100).toFixed(1) + "%"),
        "Task time " + delivery.totalDurationMs + "ms",
      ].join(" • ")));
    for (const result of results.filter(r => !r.passed)) {
      console.log(
        picocolors.red(
          "✖ " + result.taskId + " • " + (result.agentError || result.failureReasons.join(", ")),
        ),
      );
    }
    console.log(picocolors.gray(`Report: ${reportPath}`));
    if (report.comparison) {
      console.log(
        report.comparison.passed
          ? picocolors.green(
            `✔ Baseline regression gate passed (${report.comparison.baselineRunId}).`,
          )
          : picocolors.red(
            `✖ Baseline regression gate failed: ${report.comparison.findings.join(", ")}`,
          ),
      );
    }
  }
  if (!report.passed) process.exitCode = 1;
}

export { buildAcceptanceSummary } from "@cobun-oven/core";

export function loadAcceptanceSuite(
  cwd: string,
  suiteFile: string,
): AcceptanceSuite {
  const filePath = resolveSafePath(cwd, suiteFile);
  const stats = lstatSync(filePath);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error("Acceptance suite must be a real file.");
  }
  if (stats.size > MAX_SUITE_BYTES) {
    throw new Error("Acceptance suite exceeds the 1 MiB limit.");
  }
  const text = readBoundedRegularFile(filePath, MAX_SUITE_BYTES);
  if (text === undefined) throw new Error("Acceptance suite not found.");
  const raw = filePath.endsWith(".json") ? JSON.parse(text) : parseYaml(text);
  const suite = AcceptanceSuiteSchema.parse(raw);
  if (suite.metadata.fixturePaths.length === 0) return suite;
  const fixtureHash = computeAcceptanceFixtureHash(
    cwd,
    suite.metadata.fixturePaths,
  );
  if (
    suite.metadata.fixtureHash !== undefined
    && suite.metadata.fixtureHash.toLowerCase() !== fixtureHash
  ) {
    throw new Error(
      `Acceptance fixture hash mismatch: declared ${suite.metadata.fixtureHash}, observed ${fixtureHash}.`,
    );
  }
  return AcceptanceSuiteSchema.parse({
    ...suite,
    metadata: { ...suite.metadata, fixtureHash },
  });
}

/** Hash an explicitly declared, bounded fixture tree without following links. */
export function computeAcceptanceFixtureHash(
  cwd: string,
  fixturePaths: readonly string[],
): string {
  const files: Array<{ path: string; absolutePath: string; size: number }> = [];
  const directories: string[] = [];
  let totalBytes = 0;
  const visit = (requestedPath: string, absolutePath: string): void => {
    const normalized = requestedPath.replace(/\\/g, "/").replace(/^\.\//, "");
    if (isSensitiveFixturePath(normalized)) {
      throw new Error(
        `Acceptance fixture path is sensitive or generated: ${normalized}`,
      );
    }
    const stats = lstatSync(absolutePath);
    if (stats.isSymbolicLink()) {
      throw new Error(
        `Acceptance fixtures cannot contain symbolic links: ${normalized}`,
      );
    }
    if (stats.isDirectory()) {
      directories.push(normalized.replace(/\/$/, ""));
      for (const name of readdirSync(absolutePath).sort((a, b) => a.localeCompare(b, "en"))) {
        visit(
          `${normalized.replace(/\/$/, "")}/${name}`,
          join(absolutePath, name),
        );
      }
      return;
    }
    if (!stats.isFile()) {
      throw new Error(
        `Acceptance fixture must be a regular file or directory: ${normalized}`,
      );
    }
    if (stats.size > MAX_FIXTURE_FILE_BYTES) {
      throw new Error(
        `Acceptance fixture file exceeds the 8 MiB limit: ${normalized}`,
      );
    }
    totalBytes += stats.size;
    if (totalBytes > MAX_FIXTURE_TOTAL_BYTES) {
      throw new Error(
        "Acceptance fixture tree exceeds the 64 MiB total limit.",
      );
    }
    files.push({ path: normalized, absolutePath, size: stats.size });
    if (files.length > MAX_FIXTURE_FILES) {
      throw new Error(
        `Acceptance fixture tree exceeds ${MAX_FIXTURE_FILES} files.`,
      );
    }
  };

  for (const requestedPath of Array.from(new Set(fixturePaths)).sort()) {
    const absolutePath = resolveSafePath(cwd, requestedPath);
    const normalized = relative(resolve(cwd), absolutePath).replace(/\\/g, "/");
    visit(normalized, absolutePath);
  }
  const digest = createHash("sha256");
  for (const directory of directories.sort()) {
    digest.update(`directory\0${directory}\0`, "utf8");
  }
  for (const file of files.sort((left, right) => left.path.localeCompare(right.path, "en"))) {
    const content = readBoundedRegularFileBuffer(
      file.absolutePath,
      MAX_FIXTURE_FILE_BYTES,
      { allowSymbolicLink: false },
    );
    if (content === undefined || content.byteLength !== file.size) {
      throw new Error(`Acceptance fixture changed while hashing: ${file.path}`);
    }
    digest.update(`file\0${file.path}\0${file.size}\0`, "utf8");
    digest.update(content);
    digest.update("\0", "utf8");
  }
  return digest.digest("hex");
}

function isSensitiveFixturePath(filePath: string): boolean {
  const normalized = `/${filePath.toLowerCase().replace(/\\/g, "/")}/`;
  const name = basename(filePath).toLowerCase();
  return (
    normalized.includes("/.git/")
    || normalized.includes("/.cobun/")
    || normalized.includes("/node_modules/")
    || name === ".env"
    || name.startsWith(".env.")
    || name === ".npmrc"
    || name === ".pypirc"
    || name === "id_rsa"
    || name === "id_ed25519"
  );
}

/** Load a prior bounded report for a same-workspace regression comparison. */
export function loadAcceptanceReport(
  cwd: string,
  reportFile: string,
): AcceptanceReport {
  const filePath = resolveSafePath(cwd, reportFile);
  const stats = lstatSync(filePath);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error("Acceptance baseline must be a real file.");
  }
  if (stats.size > MAX_REPORT_BYTES) {
    throw new Error("Acceptance baseline exceeds the 4 MiB limit.");
  }
  const text = readBoundedRegularFile(filePath, MAX_REPORT_BYTES);
  if (text === undefined) throw new Error("Acceptance baseline was not found.");
  return AcceptanceReportSchema.parse(JSON.parse(text));
}

/**
 * Give the Agent the same reviewed verification evidence used by the outer
 * acceptance scorer. This enables its normal repair loop and completion gate
 * without treating arbitrary `node file.js` commands as globally trusted.
 */
export function writeAcceptanceVerificationContract(
  cwd: string,
  task: AcceptanceSuite["tasks"][number],
): string | undefined {
  if (task.verification.length === 0) return undefined;
  const suites = Object.fromEntries(
    task.verification.map((check, index) => [
      `${String(index + 1).padStart(2, "0")}-${check.name}`,
      check.command,
    ]),
  );
  const contract = VerificationContractSchema.parse({
    suites,
    ...(task.mode === "single" && task.requiredChangedFiles.length ? { requireChanges: true } : {}),
    maxRepairAttempts: 3,
  });
  const filePath = resolveSafePath(cwd, join(DATA_DIRECTORY_NAME, "verification.json"));
  writeJsonAtomically(filePath, contract);
  return filePath;
}

async function runVerificationChecks(
  cwd: string,
  checks: AcceptanceSuite["tasks"][number]["verification"],
): Promise<AcceptanceCheckResult[]> {
  const results: AcceptanceCheckResult[] = [];
  for (const check of checks) {
    const startedAt = Date.now();
    try {
      const windows = process.platform === "win32";
      const result = await runForegroundProcess(
        windows ? process.env.ComSpec ?? "cmd.exe" : "/bin/sh",
        windows ? ["/d", "/s", "/c", check.command] : ["-c", check.command],
        {
          cwd,
          env: buildSanitizedChildEnvironment({ mode: "minimal" }),
          timeoutMs: check.timeoutMs,
          maxOutputBytes: 4 * 1024 * 1024,
        },
      );
      const output = [
        result.stdout,
        result.stderr,
        result.timedOut
          ? "Verification timed out."
          : result.isMaxBuffer
          ? "Verification exceeded output limit."
          : result.failed && result.exitCode === undefined
          ? result.shortMessage
          : "",
      ].filter(Boolean).join("\n");
      results.push({
        name: check.name,
        passed: !result.failed && !result.outcomeUnknown,
        durationMs: Date.now() - startedAt,
        exitCode: result.exitCode,
        summary: output ? safeSummary(output) : "",
      });
    } catch (error: unknown) {
      const exitCode = typeof error === "object"
          && error !== null
          && "code" in error
          && typeof error.code === "number"
        ? error.code
        : undefined;
      results.push({
        name: check.name,
        passed: false,
        durationMs: Date.now() - startedAt,
        exitCode,
        summary: safeSummary(error),
      });
    }
  }
  return results;
}

function writeEvaluationTrace(
  cwd: string,
  runId: string,
  taskId: string,
  trace: unknown,
): string {
  const relativePath = join(
    ".cobun",
    "evaluations",
    runId,
    `${taskId}.trace.json`,
  );
  writeJsonAtomically(resolveSafePath(cwd, relativePath), trace);
  return relativePath.replace(/\\/g, "/");
}

function writeEvaluationReport(
  cwd: string,
  runId: string,
  report: AcceptanceReport,
): string {
  const filePath = resolveSafePath(
    cwd,
    join(DATA_DIRECTORY_NAME, "evaluations", `${runId}.json`),
  );
  writeJsonAtomically(filePath, report);
  return filePath;
}

function writeJsonAtomically(filePath: string, value: unknown): void {
  const directory = dirname(filePath);
  if (existsSync(directory)) {
    const stats = lstatSync(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error("Evaluation output directory must be a real directory.");
    }
  } else {
    mkdirSync(directory, { recursive: true });
  }
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, JSON.stringify(value, null, 2), {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    if (existsSync(filePath)) rmSync(filePath, { force: true });
    renameSync(temporaryPath, filePath);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

function safeSummary(value: unknown): string {
  const raw = value instanceof Error
    ? value.message
    : typeof value === "string"
    ? value
    : JSON.stringify(value);
  return redactSecrets(raw || "unknown error")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-MAX_VERIFICATION_OUTPUT);
}
