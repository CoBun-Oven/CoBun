import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { AcceptanceSuiteSchema } from "@cobun-oven/core";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ledgerFailure } from "./project-ledger.mjs";
import { evaluateProjects, projectInteraction } from "./project-workloads.mjs";
import {
  evaluateAcceptanceSuite,
  loadAcceptanceReport,
} from "../../packages/cli/src/commands/eval.ts";

test("project replays repair a failed check, migrate both callers and reopen a durable session", {
  timeout: 60000,
}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-reports-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const report = await evaluateProjects(cwd, {});
  assert.equal(
    report.passedTasks,
    4,
    JSON.stringify(report.results.map(r => [r.failureReasons, r.agentError, r.checks])),
  );
  const path = ".cobun/evaluations/" + report.runId + ".json";
  const saved = loadAcceptanceReport(cwd, path);
  assert.deepEqual(saved.summary.efficiency, {
    verifiedTasks: 3,
    firstPassTasks: 2,
    firstPassRate: 2 / 3,
    repairTasks: 1,
    firstRepairTasks: 1,
    firstRepairRate: 1,
    totalModelTurns: 23,
    totalToolRuns: 13,
    toolRunsPerSuccess: 3.25,
    tasksWithKnownCost: 0,
    totalCostUsd: null,
    costPerSuccessUsd: null,
  });
  assert.equal(saved.summary.delivery.recoveredTasks, 1);
  assert.equal(saved.summary.delivery.resumedTasks, 1);
  assert.equal(saved.summary.delivery.tokensPerSuccess, null);
  assert.equal(saved.summary.delivery.weightedCacheRate, null);
  const [repair, migrate, resumed] = saved.results;
  assert.deepEqual(repair.reliability.verificationHistory, [false, true]);
  assert.equal(migrate.changedFiles.length, 2);
  assert.deepEqual(migrate.changedFiles, resumed.changedFiles);
  assert.equal(resumed.reliability.resumedCount, 1);
  assert.equal(resumed.reliability.attempts, 4);
  for (const result of saved.results) {
    assert.equal(result.checks[0].exitCode, 0);
    const trace = JSON.parse(readFileSync(join(cwd, result.traceFile), "utf8"));
    if (result.agentRunId) {
      assert.equal(trace.agentRunId, result.agentRunId);
      assert.equal(trace.children.length, 6);
      assert.equal(result.reliability.modelTurns, 10);
      assert.equal(result.reliability.verificationHistory, undefined);
      assert.deepEqual(result.changedFiles, migrate.changedFiles);
      continue;
    }
    assert.equal(trace.session.id, result.sessionId);
    assert.ok(!trace.history?.length);
  }
  await assert.rejects(
    evaluateProjects(cwd, { baseline: path, task: "resume-batch-migration" }),
    /Incompatible/,
  );
  await assert.rejects(
    evaluateProjects(cwd, { baseline: path, maxCostRegressionPercent: 0 }),
    /known cost/,
  );
});

test("a committed verifier rename blocks outer checks without touching the original dirty tree", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-committed-eval-"));
  const exitCode = process.exitCode;
  t.after(() => {
    process.exitCode = exitCode;
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  });
  const git = (dir, ...args) =>
    execFileSync("git", ["-c", "user.name=Eval", "-c", "user.email=eval@cobun.local", ...args], {
      cwd: dir,
      stdio: "pipe",
      encoding: "utf8",
    });
  git(cwd, "init", "-q");
  git(cwd, "config", "core.autocrlf", "false");
  writeFileSync(join(cwd, ".gitignore"), ".cobun/\n");
  writeFileSync(join(cwd, "verify.mjs"), "// initial\n");
  git(cwd, "add", "-A");
  git(cwd, "commit", "--no-verify", "--no-gpg-sign", "-qm", "base");
  writeFileSync(join(cwd, "verify.mjs"), "// dirty\n");
  const suite = AcceptanceSuiteSchema.parse({
    schemaVersion: 1,
    name: "isolation",
    tasks: [{
      id: "rename",
      prompt: "Update app",
      forbiddenChangedFiles: ["verify.mjs"],
      verification: [{ name: "checks", command: "node --version" }],
    }],
  });
  const report = await evaluateAcceptanceSuite(cwd, suite, { allowCommands: true }, async dir => {
    assert.equal(readFileSync(join(dir, "verify.mjs"), "utf8"), "// dirty\n");
    renameSync(join(dir, "verify.mjs"), join(dir, "renamed.mjs"));
    git(dir, "add", "-A");
    git(dir, "commit", "--no-verify", "--no-gpg-sign", "-qm", "move");
    return { sessionId: "", status: "completed", attempts: 1 };
  });
  const result = report.results[0];
  assert.equal(result.passed, false);
  assert.deepEqual(result.changedFiles, ["renamed.mjs", "verify.mjs"]);
  assert.deepEqual(result.checks, []);
  assert.ok(result.failureReasons.includes("forbidden_file_changed:verify.mjs"));
  assert.equal(readFileSync(join(cwd, "verify.mjs"), "utf8"), "// dirty\n");
  assert.equal(git(cwd, "branch", "--list", "cobun-wt-*"), "");
});

test(
  "two-file ledger incorporates a queued correction without rewriting the first file",
  { timeout: 60000 },
  async t => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-ledger-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
    const report = await evaluateProjects(cwd, { task: "resume-order-ledger" });
    const [result] = report.results;
    assert.ok(report.passed, JSON.stringify(result.failureReasons));
    assert.equal(result.reliability.resumedCount, 1);
    assert.equal(result.reliability.modelTurns, 5);
    const trace = JSON.parse(readFileSync(join(cwd, result.traceFile), "utf8"));
    assert.equal(result.reliability.toolRuns, 4);
    assert.deepEqual(trace.plan.binding.deliverables, ["ledger.json", "totals.json"]);
    const initial = structuredClone(trace.plan);
    initial.items[1].status = "pending";
    const receipt = { delivery: { confirmed: result.changedFiles, outstanding: [] } };
    assert.equal(ledgerFailure(initial, trace, receipt), undefined);
    const extra = [...trace.toolCalls, { toolName: "write_file" }];
    assert.match(ledgerFailure(initial, { ...trace, toolCalls: extra }, receipt), /one write/);
    initial.binding.acceptance.push("Original obligation");
    assert.match(ledgerFailure(initial, trace, receipt), /requirements changed/);
    assert.deepEqual(result.changedFiles, ["ledger.json", "totals.json"]);
    assert.equal(report.summary.efficiency.costPerSuccessUsd, null);
  },
);

test("offline and paid replays never grant a run or spending extension", async () => {
  assert.equal(await projectInteraction.askApproval("Increase the budget limit?"), false);
  assert.equal(await projectInteraction.askApproval("Continue executing?"), false);
});

test("shipping repair merges a concurrent fee change and verifies threshold boundaries", {
  timeout: 30000,
}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-shipping-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const report = await evaluateProjects(cwd, { task: "repair-shipping" });
  assert.equal(report.passed, true, JSON.stringify(report.results[0].failureReasons));
  assert.deepEqual(report.results[0].changedFiles, ["rates.json", "zones.json"]);
  assert.equal(report.results[0].reliability.toolRuns, 7);
});

test("Flash only counts successful reads with a matching result", async () => {
  const { completedFixtureReads } = await import("./project-live.mjs");
  const call = path => ({
    type: "tool_call",
    toolCall: { id: "id", name: "read_file", arguments: JSON.stringify({ path }) },
  });
  const result = isError => ({
    type: "tool_result",
    toolResult: { name: "read_file", toolCallId: "id", isError },
  });
  const content = [
    result(false),
    call("failed"),
    result(true),
    call("ok"),
    result(false),
    call("pending"),
    { type: "tool_call", toolCall: { id: "id", name: "read_file", arguments: "{" } },
    result(false),
    { type: "tool_call", toolCall: { id: "id", name: "read_file", arguments: '{"path":123}' } },
    result(false),
  ];
  assert.deepEqual([...completedFixtureReads([{ content }])], ["ok"]);
});

test("Flash shipping tool contracts permit only fixture reads and configuration writes", async () => {
  const { fixtureSchemas } = await import("./project-live.mjs");
  const schemas = fixtureSchemas("repair-shipping");
  assert.deepEqual([...schemas.keys()].sort(), ["read_file", "write_file"]);
  const read = schemas.get("read_file");
  const write = schemas.get("write_file");
  assert.ok(read.safeParse({ path: "checkout.mjs" }).success);
  for (const path of ["../zones.json", "verify.mjs", "/tmp/rates.json"]) {
    assert.ok(!read.safeParse({ path }).success);
    assert.ok(!write.safeParse({ path, content: "{}" }).success);
  }
  assert.ok(!write.safeParse({ path: "checkout.mjs", content: "{}" }).success);
  assert.ok(write.safeParse({ path: "rates.json", content: "{}" }).success);
  const rejected = write.safeParse({ path: "rates.json", content: "x" });
  assert.equal(rejected.success, false);
  assert.match(rejected.error.issues[0].message, /rates.json.*valid JSON/);
  assert.ok(!rejected.error.message.includes('"x"'));
  assert.ok(!fixtureSchemas("resume-order-ledger").has("read_file"));
  const inventory = fixtureSchemas("repair-inventory");
  assert.ok(inventory.get("read_file").safeParse({ path: "regression.json" }).success);
  assert.ok(!inventory.get("read_file").safeParse({ path: "verify.py" }).success);
  assert.ok(!inventory.get("write_file").safeParse({ path: "schema.sql", content: "" }).success);
});

test("an inventory boundary regression must fail before both queries and the new test pass", {
  timeout: 30000,
}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-inventory-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const report = await evaluateProjects(cwd, { task: "repair-inventory" });
  const [result] = report.results;
  assert.equal(report.passed, true, JSON.stringify([result.agentError, result.failureReasons]));
  assert.deepEqual(result.reliability.verificationHistory, [false, true]);
  assert.deepEqual(result.changedFiles, ["available.sql", "regression.json", "reorder.sql"]);
});

test(
  "targeted catalog edit recalls a saved price floor before changing exactly one late SKU",
  { timeout: 30000 },
  async t => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-catalog-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const task = "update-catalog-price";
    const { fixtureSchemas } = await import("./project-live.mjs");
    const tools = fixtureSchemas(task);
    assert.deepEqual([...tools.keys()], ["read_file", "edit_file"]);
    const edit = tools.get("edit_file");
    assert.ok(!edit.safeParse({ path: "checkout.mjs", oldText: "x", newText: "y" }).success);
    assert.ok(
      !edit.safeParse({ path: "catalog.json", oldText: "x", newText: "y", replaceAll: true })
        .success,
    );
    const report = await evaluateProjects(cwd, { task });
    const [result] = report.results;
    assert.ok(report.passed, JSON.stringify([result.failureReasons, result.agentError]));
    assert.deepEqual(result.changedFiles, ["catalog.json"]);
    assert.equal(result.reliability.toolRuns, 4);
  },
);

test("the held-out order fixture keeps its original input, verifier and budget", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-held-out-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const { orderSuite, fixtureSchemas } = await import("./project-live.mjs");
  const id = "reconcile-orders-holdout";
  const suite = orderSuite(cwd, id);
  const digest = createHash("sha256").update(JSON.stringify(suite))
    .update(readFileSync(join(cwd, "verify.mjs"))).digest("hex");
  assert.equal(digest, "9f9b06e2a2d8fda48d72a5a93fea520d81cffeda62113dce581540c9f1afc5ca");
  assert.deepEqual([...fixtureSchemas(id).keys()], ["write_file"]);
  const output = join(cwd, "reconciled.json");
  const check = () => execFileSync(process.execPath, ["verify.mjs"], { cwd, stdio: "pipe" });
  writeFileSync(output, '{"paid_cents":1256,"excluded_cents":400,"paid_count":2}');
  assert.throws(check);
  writeFileSync(output, '{"paid_cents":2331,"excluded_cents":400,"paid_count":3}');
  check();
});

test("Muse trials fail closed for missing, ambiguous and non-zero price listings", async () => {
  const { verifyMuseListing, museModel } = await import("./project-live.mjs");
  const row = { id: museModel, pricing: { prompt: "0", completion: "0.00" } };
  verifyMuseListing({ data: [row] });
  for (const data of [
    [],
    [row, row],
    [{ ...row, id: "other" }],
    [{ ...row, pricing: { prompt: "0" } }],
    [{ ...row, pricing: { ...row.pricing, request: "0.1" } }],
  ]) {
    assert.throws(() => verifyMuseListing({ data }));
  }
  await assert.rejects(evaluateProjects(".", { muse: true, flash: true }), /one live evaluation/);
});

test("restart uses revised project memory and the queued region change together", {
  timeout: 60000,
}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-routes-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const report = await evaluateProjects(cwd, { task: "resume-route-policy" });
  const [result] = report.results;
  assert.ok(report.passed, JSON.stringify(result.failureReasons));
  assert.equal(result.reliability.resumedCount, 1);
  assert.deepEqual(result.changedFiles, ["routes.json", "summary.json"]);
  assert.equal(result.checks[0].exitCode, 0);
});

test("two reopens apply each revision to the same quote and count one resumed task", {
  timeout: 60000,
}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-invoice-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const report = await evaluateProjects(cwd, {
    task: "resume-invoice-revisions",
    json: true,
    onReport: () => {},
  });
  const [result] = report.results;
  assert.ok(report.passed, JSON.stringify(result));
  assert.equal(result.reliability.resumedCount, 2);
  assert.equal(result.reliability.toolRuns, 5);
  assert.equal(report.summary.delivery.resumedTasks, 1);
  assert.equal(report.summary.delivery.recoveredTasks, 1);
  assert.deepEqual(result.changedFiles, ["invoice.json", "quote.json"]);
  assert.equal(result.checks[0].exitCode, 0);
});

test("invoice checkpoints reject stale or premature results and writes outside the fixture", async t => {
  const { invoiceId, quoteMatches, invoiceSequenceMatches } = await import("./project-invoice.mjs");
  const { fixtureSchemas } = await import("./project-live.mjs");
  const schema = fixtureSchemas(invoiceId);
  assert.ok(schema.get("read_file").safeParse({ path: "quote.json" }).success);
  assert.ok(!schema.get("read_file").safeParse({ path: "invoice.json" }).success);
  assert.ok(!schema.get("write_file").safeParse({ path: "verify.mjs", content: "{}" }).success);
  const cwd = mkdtempSync(join(tmpdir(), "cobun-quote-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, "quote.json");
  writeFileSync(path, "incomplete");
  assert.equal(quoteMatches(cwd, 0), false);
  writeFileSync(path, '{"qtyA":3,"qtyB":2,"subtotal":4650,"discount":0,"net":4650}');
  assert.equal(quoteMatches(cwd, 0), true);
  assert.equal(quoteMatches(cwd, 1), false);
  writeFileSync(join(cwd, "invoice.json"), "{}");
  assert.equal(quoteMatches(cwd, 0), false);
  const write = { toolName: "write_file", status: "success" };
  const read = { toolName: "read_file", status: "success" };
  assert.equal(invoiceSequenceMatches({ toolCalls: [write, read, read, write, write] }), false);
});

test("live read contracts list new outputs only after confirmed creation", async () => {
  const { fixtureSchemas } = await import("./project-live.mjs");
  const before = fixtureSchemas("repair-inventory", new Set());
  assert.match(before.get("write_file").shape.path.description, /Create directly.*regression.json/);
  assert.ok(before.get("read_file").safeParse({ path: "available.sql" }).success);
  assert.ok(!before.get("read_file").safeParse({ path: "regression.json" }).success);
  const after = fixtureSchemas("repair-inventory", new Set(["regression.json", "verify.py"]));
  assert.doesNotMatch(after.get("write_file").shape.path.description, /Create directly|verify.py/);
  assert.ok(after.get("read_file").safeParse({ path: "regression.json" }).success);
  assert.ok(!after.get("read_file").safeParse({ path: "verify.py" }).success);
  assert.ok(!fixtureSchemas("resume-invoice-revisions", new Set()).has("read_file"));
  assert.ok(!fixtureSchemas("resume-order-ledger", new Set(["ledger.json"])).has("read_file"));
});

test("live trial tools expose only the current stage and enforce focused catalog reads", async () => {
  const { fixtureSchemas } = await import("./project-live.mjs");
  const ledger = fixtureSchemas("resume-order-ledger", new Set(), "ledger.json").get("write_file");
  assert.ok(ledger.safeParse({ path: "ledger.json", content: "[]" }).success);
  assert.ok(!ledger.safeParse({ path: "totals.json", content: "{}" }).success);
  assert.doesNotMatch(ledger.shape.path.description, /totals.json/);
  const totals = fixtureSchemas("resume-order-ledger", new Set(["ledger.json"]), "totals.json").get(
    "write_file",
  );
  assert.ok(!totals.safeParse({ path: "ledger.json", content: "[]" }).success);
  assert.ok(totals.safeParse({ path: "totals.json", content: "{}" }).success);
  assert.throws(() => fixtureSchemas("resume-order-ledger", new Set(), "verify.mjs"), /stage/);
  const read = fixtureSchemas("update-catalog-price").get("read_file");
  assert.match(read.shape.query.description, /catalog.json/);
  assert.ok(read.safeParse({ path: "change.json" }).success);
  assert.ok(!read.safeParse({ path: "catalog.json" }).success);
  assert.ok(read.safeParse({ path: "catalog.json", query: "SKU-0001" }).success);
});
