import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentRunRevision, AgentRunStore, SessionManager } from "@cobun-oven/session";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { ORCHESTRATED_AGENT_SESSION_PATH } from "../AgentSessionBootstrap.js";
import { SessionUsageLedger } from "../SessionUsageLedger.js";
import { claimAgentRecovery, inspectAgentRecovery } from "./AgentRecovery.js";
import { ownsEditTargets } from "./AgentOwnership.js";

function root(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "cobun-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test("a replacement process reattaches the isolated writer and accounts only new charges", t => {
  const cwd = root(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "agent@example.invalid");
  writeFileSync(join(cwd, ".gitignore"), ".cobun/\n");
  git("add", ".gitignore");
  git("commit", "--no-verify", "--no-gpg-sign", "-qm", "base");
  const manager = new WorktreeManager(cwd);
  const writer = manager.createWorktree("worker");
  const workspace = manager.identifyWorkspace(writer.path);
  assert.notEqual(workspace, "main");
  const sessions = new SessionManager(cwd, ORCHESTRATED_AGENT_SESSION_PATH);
  const session = sessions.startNewSession("provider", "model");
  const usage = { totalCostEstimate: 0.2, totalInputTokens: 5, totalOutputTokens: 3 };
  sessions.updateUsage(usage);
  const store = new AgentRunStore(cwd);
  store.initialize();
  const loader = fileURLToPath(
    new URL("../../../../../scripts/testing/register.mjs", import.meta.url),
  );
  // Exit without finishing the run or releasing its lease.
  execFileSync(process.execPath, [
    "--import",
    loader,
    "--input-type=module",
    "-e",
    `
    import { AgentRunStore } from "@cobun-oven/session";
    const store = new AgentRunStore(process.cwd());
    store.initialize();
    const run = store.createRun({task:"restore",budgetUsd:1});
    const agent = store.addAgent(run.id,{role:"writer",task:"continue",model:"model",
      workspace:${JSON.stringify(workspace)}, allowedTools:["edit_file"],
      access:{mode:"write",scopes:["src"]},budgetUsd:0.7});
    store.updateAgent(run.id,agent.id,{status:"running",sessionId:${JSON.stringify(session.id)}});
    store.recordUsage(run.id,{totalCostEstimate:0.8,totalInputTokens:20,totalOutputTokens:10});
  `,
  ], { cwd, timeout: 15000 });
  const [run] = store.listRuns();
  const agent = run.agents[0];
  const claim = () => claimAgentRecovery(cwd, run.id, agent.id, "provider", 1);
  const recovery = claim();
  assert.equal(recovery.cwd, writer.path);
  assert.deepEqual(recovery.options.allowedTools, ["edit_file"]);
  assert.deepEqual(recovery.options.agent.writeScopes, ["src"]);
  assert.throws(claim, /live process/);
  const budget = recovery.options.sharedBudget;
  const ledger = new SessionUsageLedger(budget);
  assert.throws(() => ledger.restore({ ...usage, id: "wrong" }), /reconciled/);
  ledger.restore({ ...usage, id: session.id });
  assert.throws(() => ledger.reserve(0.21, recovery.budgetLimit), /Insufficient/);
  ledger.reserve(0.1, recovery.budgetLimit);
  budget.persist();
  assert.equal(store.getRun(run.id)?.usage?.pendingCostEstimate, 0.1);
  ledger.release(0.1);
  ledger.recordCharge(0.1, true);
  budget.persist();
  assert.ok(recovery.finish("completed", ledger.costUsd));
  const finished = store.getRun(run.id);
  assert.equal(finished?.status, "failed");
  assert.equal(finished?.reviewPending, true);
  assert.equal(finished?.agents[0].status, "completed");
  assert.equal(finished?.costUsd, 0.9);
  assert.ok(workspace !== "main");
  assert.throws(
    () => manager.reopenWorkspace({ ...workspace, head: "0".repeat(40) }),
    /checkout changed/,
  );
  manager.discardWorktree(writer);
  assert.throws(() => manager.reopenWorkspace(workspace));
});

test("an unpinned legacy writer cannot silently move into the main checkout", t => {
  const cwd = root(t);
  const store = new AgentRunStore(cwd);
  store.initialize();
  const session = new SessionManager(cwd, ORCHESTRATED_AGENT_SESSION_PATH).startNewSession(
    "provider",
    "model",
  );
  const run = store.createRun({ task: "recover", budgetUsd: 1 });
  const agent = store.addAgent(run.id, {
    role: "writer",
    model: "model",
    task: "edit",
    budgetUsd: 1,
    access: { mode: "write", scopes: ["src"] },
  });
  store.updateAgent(run.id, agent.id, { status: "failed", sessionId: session.id });
  store.finishRun(run.id, "failed");
  assert.throws(
    () => claimAgentRecovery(cwd, run.id, agent.id, "provider", 1),
    /original writer workspace/,
  );
  assert.equal(store.getRun(run.id)?.status, "failed");
});

test("an unsettled request cannot acquire a new execution lease", t => {
  const cwd = root(t);
  const store = new AgentRunStore(cwd);
  store.initialize();
  const run = store.createRun({ task: "continue", budgetUsd: 1 });
  const agent = store.addAgent(run.id, {
    role: "reader",
    model: "model",
    task: "read",
    budgetUsd: 1,
    access: { mode: "read", scopes: ["*"] },
  });
  store.updateAgent(run.id, agent.id, { status: "failed", sessionId: "sess_friendly-panda-123" });
  store.recordUsage(run.id, {
    totalCostEstimate: 0.1,
    totalInputTokens: 1,
    totalOutputTokens: 0,
    pendingCostEstimate: 0.3,
  });
  store.finishRun(run.id, "failed");
  assert.throws(() => claimAgentRecovery(cwd, run.id, agent.id, "provider", 1), /unsettled/);
  assert.equal(store.getRun(run.id)?.status, "failed");
});

test("eligibility and claims honor provider, child charges, budget, and the observed revision", t => {
  const cwd = root(t);
  const store = new AgentRunStore(cwd);
  store.initialize();
  const sessions = new SessionManager(cwd, ORCHESTRATED_AGENT_SESSION_PATH);
  const child = sessions.startNewSession("provider", "model");
  const run = store.createRun({ task: "review", budgetUsd: 2 });
  const agent = store.addAgent(run.id, {
    role: "reader",
    task: "read",
    model: "model",
    budgetUsd: 1,
    access: { mode: "read", scopes: ["*"] },
  });
  store.updateAgent(run.id, agent.id, { status: "failed", sessionId: child.id });
  const closed = store.finishRun(run.id, "failed");
  const saved = closed.agents[0];
  const version = agentRunRevision(closed);
  assert.equal(inspectAgentRecovery(cwd, closed, saved, "provider", 1), undefined);
  assert.equal(inspectAgentRecovery(cwd, closed, saved, "other", 1), "provider");
  assert.equal(inspectAgentRecovery(cwd, closed, saved, "provider", 0), "budget");
  assert.throws(() => store.resumeAgent(run.id, agent.id, undefined, version, 0), /budget/);
  assert.throws(() => store.resumeAgent(run.id, agent.id, undefined, "0".repeat(64), 1), /stale/);
  sessions.updateUsage({
    totalCostEstimate: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    pendingCostEstimate: 0.1,
  });
  assert.equal(inspectAgentRecovery(cwd, closed, saved, "provider", 1), "charges");
  assert.equal(agentRunRevision(store.getRun(run.id)!), version);
  assert.throws(
    () => claimAgentRecovery(cwd, run.id, agent.id, "provider", 1, undefined, version),
    /unsettled/,
  );
});

test("a scoped edit must own the entire path set and both sides of any link", t => {
  const cwd = root(t);
  mkdirSync(join(cwd, "src"));
  mkdirSync(join(cwd, "other"));
  symlinkSync(join(cwd, "other"), join(cwd, "src", "link"), "junction");
  const owns = (...files: string[]) => ownsEditTargets(cwd, ["src"], files);
  assert.ok(owns("src/nested/new.ts"));
  assert.ok(!owns("src/link/x"));
  assert.ok(!owns("src/a", "other/b"));
  assert.ok(!owns("src/../../x"));
  assert.ok(!owns());
});
