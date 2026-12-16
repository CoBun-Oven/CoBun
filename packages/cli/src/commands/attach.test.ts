import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AgentRunStore, agentRunRevision } from "@cobun-oven/session";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { attachRun, runProgress } from "./attach.js";
import { runRunsCommand } from "./runs.js";

describe("read-only run attachment and targeted recovery", () => {
  let cwd: string;
  const capture = () => vi.spyOn(console, "log").mockImplementation(() => undefined);
  const input = { task: "private user prompt", mission: "handoff", budgetUsd: 4 };
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-attach-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  });

  it("does not create state when a record is missing or the reference is unsafe", async () => {
    capture();
    for (const name of ["@missing", "../other", "@../escape"]) {
      expect(await attachRun(name, { cwd, json: true })).toBe(1);
    }
    expect(existsSync(join(cwd, ".cobun"))).toBe(false);
  });

  it("sees a terminal update once without writing, exposing prompts or repeating heartbeats", async () => {
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun(input);
    const log = capture();
    const result = attachRun("@handoff", {
      cwd,
      json: true,
      follow: true,
      signal: AbortSignal.timeout(5000),
    });
    expect(store.getRun(run.id)).toEqual(run);
    store.renewLease(run.id);
    await delay(900);
    store.finishRun(run.id, "completed");
    expect(await result).toBe(0);
    expect(log.mock.calls).toHaveLength(2);
    expect(JSON.stringify(log.mock.calls)).not.toContain(input.task);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      next: "observe",
      owner: "live",
    });
    expect(JSON.parse(String(log.mock.calls[1]?.[0]))).toMatchObject({
      next: "done",
      owner: "closed",
    });
  });

  it("distinguishes a pending review from a verified delivery or unknown ownership", () => {
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun(input);
    const unknown = { ...run, owner: undefined, ownerPid: undefined };
    expect(runProgress(unknown, store.ownerState(unknown)).next).toBe("check-owner");
    const pending = store.finishRun(run.id, "failed", { reviewPending: true });
    expect(runProgress(pending, store.ownerState(pending)).next).toBe("review");
    expect(
      runProgress({
        ...pending,
        status: "completed",
        delivery: {
          changedFiles: 1,
          attempts: 1,
          digest: "a".repeat(64),
        },
      }, "closed").next,
    ).toBe("verify");
  });

  it("disconnects without stopping the owner", async () => {
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun(input);
    const controller = new AbortController();
    capture();
    const result = attachRun(run.id, { cwd, follow: true, signal: controller.signal });
    controller.abort();
    expect(await result).toBe(0);
    expect(store.getRun(run.id)).toEqual(run);
  });

  it("refuses expired leases when a process is still alive and rejects stale confirmations", () => {
    let now = Date.now();
    let alive = true;
    const store = new AgentRunStore(cwd, { now: () => new Date(now), isProcessAlive: () => alive });
    store.initialize();
    const run = store.createRun(input);
    const revision = agentRunRevision(run);
    now += 1000;
    const changed = store.renewLease(run.id);
    now += 60000;
    expect(runProgress(changed, store.ownerState(changed)).next).toBe("check-owner");
    expect(() => store.recoverInterruptedRuns(run.id, agentRunRevision(changed))).toThrow(
      /unconfirmed/,
    );
    alive = false;
    expect(() => store.recoverInterruptedRuns(run.id, revision)).toThrow(/changed/);
    expect(store.getRun(run.id)).toEqual(changed);
  });

  it("requires both arguments and recovers only the exact reviewed run without replay", async () => {
    const store = new AgentRunStore(cwd, { ownerPid: 2147483647 });
    store.initialize();
    const run = store.createRun(input);
    const other = store.createRun({ ...input, mission: "other" });
    const log = capture();
    const options = { cwd, json: true };
    expect(await attachRun(run.id, { ...options, follow: true, signal: AbortSignal.timeout(2000) }))
      .toBe(0);
    const revision = agentRunRevision(run);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      next: "recover",
      recoveryRevision: revision,
    });
    expect(runRunsCommand("recover", undefined, { ...options, revision })).toBe(1);
    expect(runRunsCommand("recover", run.id, options)).toBe(1);
    expect(runRunsCommand("recover", other.id, { ...options, revision })).toBe(1);
    expect(runRunsCommand("recover", run.id, { ...options, revision })).toBe(0);
    expect(store.getRun(run.id)?.status).toBe("failed");
    expect(store.getRun(other.id)).toEqual(other);
    expect(runRunsCommand("recover", run.id, { ...options, revision })).toBe(1);
  });
});
