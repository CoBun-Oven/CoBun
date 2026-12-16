import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { AgentRunStore } from "./AgentRunStore.js";

describe("AgentRunStore", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("claims each mission name once, scopes names by session and never overwrites corrupt state", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-mission-"));
    roots.push(cwd);
    const a = new AgentRunStore(cwd), b = new AgentRunStore(cwd);
    a.initialize();
    b.initialize();
    const input = { mission: "café", task: "first", budgetUsd: 1 };
    const run = a.createRun(input);
    expect(() => b.createRun({ ...input, mission: "cafe\u0301" })).toThrow();
    expect(b.getRun(run.id)).toEqual(run);
    expect(AgentRunStore.missionId(input.mission, "other")).not.toBe(run.id);
    expect(() => a.createRun({ ...input, mission: "../abc" })).toThrow();
    expect(() => a.createRun({ ...input, mission: "sk-never-save" })).toThrow();
    const file = join(cwd, ".cobun", "agent-runs", run.id + ".json");
    writeFileSync(file, "bad");
    expect(() => b.createRun(input)).toThrow();
    expect(readFileSync(file, "utf8")).toBe("bad");
  });

  it("claims only the inspected handoff and leaves unrelated interrupted runs untouched", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-staged-runs-"));
    roots.push(cwd);
    let tick = Date.now();
    const now = () => new Date(++tick);
    const original = new AgentRunStore(cwd, { now });
    original.initialize();
    const other = original.createRun({ task: "sibling", budgetUsd: 1 });
    const run = original.createRun({ task: "stage", budgetUsd: 1 });
    original.recordUsage(run.id, {
      totalInputTokens: 42,
      totalOutputTokens: 2,
      totalCostEstimate: 0.1,
      costEstimateKnown: true,
    });
    original.setHandoff(run.id, {
      plan: "{}",
      completedStages: 1,
      baseCommit: "a".repeat(40),
      workspace: { id: "integration_x", branch: "cobun-wt-integration_x-1", head: "b".repeat(40) },
      destinationRef: "refs/heads/main",
      digest: "c".repeat(64),
    });
    const successor = new AgentRunStore(cwd, { now, isProcessAlive: () => false });
    successor.initialize();
    expect(successor.recoverInterruptedRuns(run.id)).toBe(1);
    expect(successor.getRun(other.id)?.status).toBe("running");
    const snapshot = successor.getRun(run.id)!;
    successor.claimHandoff(snapshot);
    expect(() => original.claimHandoff(snapshot)).toThrow("already claimed");
    expect(() => original.setHandoff(run.id)).toThrow("another CoBun instance");
    expect(() => successor.finishRun(run.id, "completed")).toThrow("review");
    successor.setHandoff(run.id);
    successor.finishRun(run.id, "completed");
    expect(() => original.claimHandoff(snapshot)).toThrow("stale");
    const newest = original.createRun({ task: "latest", budgetUsd: 1 });
    expect(original.listRuns(2).map(item => item.id)).toEqual([newest.id, run.id]);
  });

  it("isolates team records by source before applying the display limit", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-team-source-"));
    roots.push(cwd);
    const store = new AgentRunStore(cwd);
    store.initialize();
    const source = { sessionId: "sess_friendly-panda-123", turnId: "request_1" };
    const run = store.createRun({ task: "First", source, budgetUsd: 1 });
    store.recordAssignments(run.id, [{ id: "docs", text: "Bearer private-data" }]);
    store.createRun({ task: "Other", budgetUsd: 1 });
    const [record] = store.listRuns(1, item => item.source?.sessionId === source.sessionId);
    expect(record.source).toEqual(source);
    expect(record.assignments?.[0].text).not.toContain("private-data");
    expect(() => store.resumeAgent(run.id, "agent_missing", "sess_red-fox-123")).toThrow(
      "another session",
    );
  });

  it("prioritizes the active team and invalidates headers after replacement, edits and deletion", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-team-list-"));
    roots.push(cwd);
    let tick = Date.now();
    const store = new AgentRunStore(cwd, { now: () => new Date(tick++) });
    store.initialize();
    const source = { sessionId: "sess_friendly-panda-123", turnId: "request_1" };
    const first = store.createRun({ task: "current", source, budgetUsd: 1 });
    const second = store.createRun({
      task: "recent",
      source: { ...source, turnId: "request_2" },
      budgetUsd: 1,
    });
    store.createRun({ task: "legacy", budgetUsd: 1 });
    const list = () => store.listSessionRuns(source, 2).map(run => run.task);
    expect(list()).toEqual(["current", "recent"]);
    expect(store.listSessionRuns({ sessionId: source.sessionId, resumeRunId: first.id }, 1)[0].id)
      .toBe(first.id);
    const path = (id: string) => join(cwd, ".cobun", "agent-runs", id + ".json");
    const replacement = { ...first, source: { ...source, sessionId: "sess_friendly-panda-456" } };
    writeFileSync(path(first.id) + ".tmp", JSON.stringify(replacement));
    renameSync(path(first.id) + ".tmp", path(first.id));
    expect(list()).toEqual(["recent", "legacy"]);
    writeFileSync(path(first.id), JSON.stringify({ ...first, task: "updated" }));
    rmSync(path(second.id));
    expect(list()).toEqual(["updated", "legacy"]);
    writeFileSync(path(first.id), "{");
    expect(list()).toEqual(["legacy"]);
    expect(() => store.getRun(first.id)).toThrow("Invalid agent run");
  });

  it("keeps construction side-effect free and persists bounded agent state", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
    roots.push(cwd);
    const store = new AgentRunStore(cwd);
    expect(() => store.createRun({ task: "Review authentication", budgetUsd: 2 })).toThrow(
      "initialize",
    );

    store.initialize();
    const run = store.createRun({
      task: "Review authentication",
      budgetUsd: 2,
    });
    const agent = store.addAgent(run.id, {
      role: "security-reviewer",
      task: "Inspect trust boundaries",
      model: "reviewer-model",
      budgetUsd: 0.5,
      access: { mode: "read", scopes: ["packages/auth"] },
    });
    store.updateAgent(run.id, agent.id, {
      status: "completed",
      sessionId: "sess_friendly-panda-123",
      costUsd: 0.12,
      startedAt: "2026-07-25T00:00:00.000Z",
      endedAt: "2026-07-25T00:01:00.000Z",
    });
    const steered = store.recordAgentSteering(
      run.id,
      agent.id,
      "2026-07-25T00:00:30.000Z",
    );
    const completed = store.finishRun(run.id, "completed");

    expect(steered.steering).toEqual({
      count: 1,
      lastAt: "2026-07-25T00:00:30.000Z",
    });
    expect(steered.sessionId).toBe("sess_friendly-panda-123");
    expect(completed.costUsd).toBe(0.12);
    expect(store.listRuns()).toEqual([completed]);
  });

  it("closes pending and still-draining children with their parent in one write", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-closure-"));
    roots.push(cwd);
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun({ task: "cancel", budgetUsd: 1 });
    const add = (role: string) =>
      store.addAgent(run.id, {
        role,
        task: "fixture",
        model: "fixture",
        budgetUsd: 0,
        access: { mode: "read", scopes: ["*"] },
      });
    const child = add("first");
    add("waiting");
    store.updateAgent(run.id, child.id, { status: "running" });
    expect(() => store.finishRun(run.id, "completed")).toThrow("unfinished");
    const aborted = store.finishRun(run.id, "aborted");
    expect(aborted.agents.map(agent => agent.status)).toEqual(["aborted", "blocked"]);
    expect(aborted.agents.every(agent => agent.endedAt === aborted.updatedAt)).toBe(true);
    expect(() => store.updateAgent(run.id, child.id, { status: "completed" })).toThrow();
    expect(store.finishRun(run.id, "aborted")).toEqual(aborted);
  });

  it("persists shared budget holds without losing them to child completion", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-budget-"));
    roots.push(cwd);
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun({ task: "Shared budget", budgetUsd: 1 });
    const agent = store.addAgent(run.id, {
      role: "writer",
      task: "Edit",
      model: "fixture",
      budgetUsd: 0.5,
      access: { mode: "write", scopes: ["workspace"] },
    });
    const usage = {
      totalCostEstimate: 0.2,
      pendingCostEstimate: 0.3,
      costEstimateKnown: false,
      totalInputTokens: 100,
      totalOutputTokens: 20,
    };
    store.recordUsage(run.id, usage);
    store.updateAgent(run.id, agent.id, { status: "failed", costUsd: 0.1 });
    expect(store.listRuns()[0]).toMatchObject({ costUsd: 0.2, usage });
    const finished = store.finishRun(run.id, "failed");
    expect(finished).toMatchObject({ costUsd: 0.2, usage });
    expect(() => store.recordUsage(run.id, { ...usage, pendingCostEstimate: NaN })).toThrow();
  });

  it("rejects stale child-agent transitions and keeps terminal run cleanup idempotent", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
    roots.push(cwd);
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun({ task: "Guard lifecycle", budgetUsd: 1 });
    const agent = store.addAgent(run.id, {
      role: "reviewer",
      task: "Review the diff",
      model: "reviewer-model",
      budgetUsd: 1,
      access: { mode: "read", scopes: ["workspace"] },
    });
    store.updateAgent(run.id, agent.id, { status: "running" });
    store.updateAgent(run.id, agent.id, { status: "completed" });

    expect(() => store.updateAgent(run.id, agent.id, { status: "failed" })).toThrow("resume");

    const completed = store.finishRun(run.id, "completed");
    expect(store.finishRun(run.id, "completed")).toEqual(completed);
    expect(() => store.renewLease(run.id)).toThrow("terminal");
    expect(() => store.recordAgentSteering(run.id, agent.id)).toThrow("terminal");
    expect(store.getRun(run.id)).toEqual(completed);
    expect(() => store.finishRun(run.id, "failed")).toThrow("terminal");
  });

  it("preserves the last readable run when a valid update exceeds the disk byte limit", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-run-bytes-"));
    roots.push(cwd);
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun({ task: "bounded run", budgetUsd: 1 });
    const input = {
      role: "writer",
      task: "edit",
      model: "test",
      budgetUsd: 1,
      access: { mode: "write" as const, scopes: Array(100).fill("文".repeat(1000)) },
    };
    for (let index = 0; index < 6; index++) store.addAgent(run.id, input);
    const previous = store.getRun(run.id);
    expect(() => store.addAgent(run.id, input)).toThrow("size limit");
    expect(store.getRun(run.id)).toEqual(previous);
  });

  it("rejects invalid persisted records", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
    roots.push(cwd);
    const store = new AgentRunStore(cwd);
    store.initialize();
    expect(() => store.getRun("../escape")).toThrow("Invalid agent run id");
  });

  it("does not create agent-run data through an ancestor directory link", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
    const outside = mkdtempSync(join(tmpdir(), "cobun-agent-runs-outside-"));
    roots.push(cwd, outside);
    symlinkSync(
      outside,
      join(cwd, ".cobun"),
      process.platform === "win32" ? "junction" : "dir",
    );

    expect(() => new AgentRunStore(cwd).initialize()).toThrow(
      /outside workspace boundary|symbolic link|junction/,
    );
    expect(readdirSync(outside)).toEqual([]);
  });

  it("recovers dead-process agents and explicitly reopens persisted children", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
    roots.push(cwd);
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun({ task: "Recover child", budgetUsd: 2 });
    const agent = store.addAgent(run.id, {
      role: "coder:1",
      task: "Continue implementation",
      workspace: "main",
      model: "coder-model",
      budgetUsd: 1,
      access: { mode: "write", scopes: ["workspace"] },
    });
    store.updateAgent(run.id, agent.id, {
      status: "running",
      sessionId: "sess_friendly-panda-123",
      startedAt: "2026-08-09T00:00:00.000Z",
    });

    const runFile = join(cwd, ".cobun", "agent-runs", `${run.id}.json`);
    const persisted = JSON.parse(readFileSync(runFile, "utf8")) as {
      ownerPid?: number;
      owner?: unknown;
    };
    delete persisted.owner;
    persisted.ownerPid = 2_147_483_647;
    writeFileSync(runFile, `${JSON.stringify(persisted, null, 2)}\n`, "utf8");

    expect(store.recoverInterruptedRuns()).toBe(1);
    expect(store.getRun(run.id)?.agents[0]).toMatchObject({
      status: "failed",
      sessionId: "sess_friendly-panda-123",
      error: expect.stringContaining("can be resumed"),
    });

    expect(store.resumeAgent(run.id, agent.id)).toMatchObject({
      status: "running",
      sessionId: "sess_friendly-panda-123",
    });
    expect(store.getRun(run.id)).toMatchObject({
      status: "running",
      ownerPid: process.pid,
    });
    expect(() => store.resumeAgent(run.id, agent.id)).toThrow(
      "still owned by a live process",
    );
  });

  it("recovers interrupted runs older than the public history window", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
    roots.push(cwd);
    const startedAt = new Date("2026-08-09T00:00:00.000Z");
    const store = new AgentRunStore(cwd, {
      now: () => startedAt,
      isProcessAlive: () => false,
    });
    store.initialize();
    const interrupted = store.createRun({
      task: "Recover the oldest interrupted run",
      budgetUsd: 1,
    });
    const runDirectory = join(cwd, ".cobun", "agent-runs");

    for (let index = 0; index < 100; index += 1) {
      const timestamp = new Date(
        startedAt.getTime() + (index + 1) * 1_000,
      ).toISOString();
      const completed = {
        ...interrupted,
        id: `run_filler-${index}`,
        status: "completed",
        createdAt: timestamp,
        updatedAt: timestamp,
        owner: undefined,
        ownerPid: undefined,
      };
      writeFileSync(
        join(runDirectory, `${completed.id}.json`),
        `${JSON.stringify(completed, null, 2)}\n`,
        "utf8",
      );
    }

    expect(store.listRuns(100)).toHaveLength(100);
    expect(store.listRuns(100).some((run) => run.id === interrupted.id)).toBe(
      false,
    );
    expect(store.recoverInterruptedRuns()).toBe(1);
    expect(store.getRun(interrupted.id)?.status).toBe("failed");
  });

  it("expires stale instance leases and rejects writes from the previous owner", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
    roots.push(cwd);
    let now = new Date("2026-08-09T00:00:00.000Z");
    const common = {
      now: () => now,
      ownerPid: 42,
      processStartedAt: "2026-08-08T23:59:00.000Z",
      leaseDurationMs: 5_000,
      isProcessAlive: () => true,
    };
    const original = new AgentRunStore(cwd, {
      ...common,
      ownerInstanceId: "cobun_instance-a",
    });
    original.initialize();
    const run = original.createRun({ task: "Lease takeover", budgetUsd: 1 });
    const agent = original.addAgent(run.id, {
      role: "coder",
      task: "Continue safely",
      workspace: "main",
      model: "coder-model",
      budgetUsd: 1,
      access: { mode: "write", scopes: ["workspace"] },
    });
    original.updateAgent(run.id, agent.id, {
      status: "running",
      sessionId: "sess_friendly-panda-123",
    });

    const successor = new AgentRunStore(cwd, {
      ...common,
      ownerInstanceId: "cobun_instance-b",
    });
    successor.initialize();
    expect(successor.recoverInterruptedRuns()).toBe(0);

    now = new Date("2026-08-09T00:00:06.000Z");
    expect(() => original.renewLease(run.id)).toThrow("expired");
    expect(successor.recoverInterruptedRuns()).toBe(1);
    expect(() => original.updateAgent(run.id, agent.id, { costUsd: 99 })).toThrow("terminal");
    expect(successor.resumeAgent(run.id, agent.id)).toMatchObject({
      status: "running",
    });
    expect(successor.getRun(run.id)?.owner?.instanceId).toBe(
      "cobun_instance-b",
    );
    expect(() => original.updateAgent(run.id, agent.id, { status: "failed" })).toThrow(
      "another CoBun instance",
    );
  });

  it("surfaces lease heartbeat loss to the owner instead of failing silently", () => {
    vi.useFakeTimers();
    try {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
      roots.push(cwd);
      const store = new AgentRunStore(cwd, { leaseDurationMs: 5_000 });
      store.initialize();
      const run = store.createRun({
        task: "Heartbeat diagnostics",
        budgetUsd: 1,
      });
      const lockLoss = vi.fn();
      const stop = store.startLeaseHeartbeat(run.id, { onLeaseLost: lockLoss });
      rmSync(join(cwd, ".cobun", "agent-runs", `${run.id}.json`));

      vi.advanceTimersByTime(2_000);

      expect(lockLoss).toHaveBeenCalledOnce();
      expect(String(lockLoss.mock.calls[0]?.[0])).toContain("not found");
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symbolic-link agent-run directory",
    () => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-runs-"));
      roots.push(cwd);
      const target = join(cwd, "external-runs");
      mkdirSync(target);
      mkdirSync(join(cwd, ".cobun"));
      symlinkSync(target, join(cwd, ".cobun", "agent-runs"), "dir");

      expect(() => new AgentRunStore(cwd).initialize()).toThrow(
        "real directory",
      );
    },
  );
});
