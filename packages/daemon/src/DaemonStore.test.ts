import { afterEach, describe, expect, it } from "../../../scripts/testing/support.mjs";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { DaemonStore } from "./DaemonStore.js";
import { MAX_DAEMON_TASKS, type DaemonTaskRecord } from "./DaemonProtocol.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";

function expireLease(root: string, task: DaemonTaskRecord): void {
  if (!task.owner) throw new Error("Task has no lease");
  writeFileSync(
    join(root, "tasks", task.id + ".json"),
    JSON.stringify({
      ...task,
      owner: { ...task.owner, leaseExpiresAt: new Date(0).toISOString() },
    }),
  );
}

describe("DaemonStore", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });

  it("rejects a replayed resume even after the next attempt has ended in another store", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-resume-"));
    roots.push(root);
    const original = new DaemonStore(root);
    const other = new DaemonStore(root);
    original.initialize();
    other.initialize();
    const task = original.createTask({
      cwd: root,
      prompt: "run",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    other.cancelTask(task.id);
    expect(original.resumeTask(task.id, 1).attempt).toBe(2);
    other.cancelTask(task.id);
    expect(() => original.resumeTask(task.id, 1)).toThrow(/attempt 1.*attempt 2/i);
    expect(other.getTask(task.id)).toMatchObject({ state: "canceled", attempt: 2 });
    expect(other.resumeTask(task.id, 2).attempt).toBe(3);
  });

  it("returns the same retained admission across stores and gives a removed submission a new identity", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-admission-"));
    roots.push(root);
    const open = () => {
      const store = new DaemonStore(root);
      store.initialize();
      return store;
    };
    const input = {
      cwd: root,
      prompt: "inspect",
      idempotencyKey: "operation-001",
      options: { fullAccess: false, fullAccessConfirmed: false },
    };
    const first = open();
    const task = first.createTask(input);
    const other = open();
    expect(other.createTask(input).id).toBe(task.id);
    expect(() => other.createTask({ ...input, prompt: "different" })).toThrow(/different request/i);
    first.cancelTask(task.id);
    expect(other.createTask(input)).toMatchObject({ id: task.id, state: "canceled", attempt: 1 });
    other.removeTask(task.id);
    expect(first.createTask(input).id).not.toBe(task.id);
  });

  it("replays a retained key at capacity and never dispatches around an unreadable keyed receipt", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-key-capacity-"));
    roots.push(root);
    const store = new DaemonStore(root);
    store.initialize();
    const input = {
      cwd: root,
      prompt: "inspect",
      options: { fullAccess: false, fullAccessConfirmed: false },
    };
    const unkeyed = store.createTask(input);
    expect(store.createTask(input).id).not.toBe(unkeyed.id);
    const keyed = { ...input, idempotencyKey: "once" };
    const task = store.createTask(keyed);
    for (let index = 3; index < MAX_DAEMON_TASKS; index++)
      writeFileSync(
        join(root, "tasks", "task_" + index.toString(16).padStart(32, "0") + ".json"),
        "{}",
      );
    expect(store.createTask(keyed).id).toBe(task.id);
    expect(() => store.createTask(input)).toThrow(/retention limit/);
    store.removeTask(store.cancelTask(unkeyed.id).id);
    writeFileSync(join(root, "tasks", task.id + ".json"), "{}");
    expect(() => store.createTask(keyed)).toThrow();
    expect(store.createTask({ ...input, idempotencyKey: "separate" }).state).toBe("queued");
  });

  it("persists bounded task state and replayable event sequences", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-store-"));
    roots.push(root);
    const workspace = mkdtempSync(join(tmpdir(), "cobun-daemon-workspace-"));
    roots.push(workspace);
    const store = new DaemonStore(root);
    store.initialize();
    const task = store.createTask({
      cwd: workspace,
      prompt: "inspect",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    expect(task.state).toBe("queued");
    expect(() => store.resumeTask(task.id)).toThrow(/queued/);
    store.claimTask(task.id);
    store.appendEvent(task.id, "agent_started", { detail: "safe" });
    store.appendEvent(task.id, "tool_result", { output: "redacted" });

    const page = store.readEvents(task.id, 1);
    expect(page.resyncRequired).toBe(false);
    expect(page.events).toHaveLength(1);
    expect(page.events[0]).toMatchObject({ sequence: 2, type: "tool_result" });
    expect(store.getTask(task.id)).toMatchObject({
      state: "running",
      eventCount: 2,
    });
    const canceled = store.cancelTask(task.id);
    expect(canceled.state).toBe("canceled");
    expect(canceled).toMatchObject({
      failureCode: "canceled",
      retryable: false,
    });
    expect(canceled.owner).toBeUndefined();
    expect(store.removeTask(task.id).id).toBe(task.id);
    expect(store.getTask(task.id)).toBeUndefined();
  });

  it("marks a prior daemon owner orphaned instead of claiming success", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-recovery-"));
    roots.push(root);
    const workspace = mkdtempSync(
      join(tmpdir(), "cobun-daemon-recovery-workspace-"),
    );
    roots.push(workspace);
    const first = new DaemonStore(root);
    first.initialize();
    const task = first.createTask({
      cwd: workspace,
      prompt: "recover",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    const owned = first.claimTask(task.id);

    const restarted = new DaemonStore(root);
    restarted.initialize();
    expect(restarted.listTasks()[0]).toEqual(owned);
    expireLease(root, owned);
    expect(restarted.getTask(task.id)).toMatchObject({
      state: "orphaned",
      error: expect.stringContaining("resume explicitly"),
      failureCode: "lease_expired",
      retryable: true,
    });
    expect(restarted.resumeTask(task.id)).toMatchObject({
      state: "queued",
      attempt: 2,
      failureCode: undefined,
      recoveryHint: undefined,
    });
  });

  it("rejects stale owner completion after explicit cross-process recovery", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-lease-"));
    roots.push(root);
    const workspace = mkdtempSync(
      join(tmpdir(), "cobun-daemon-lease-workspace-"),
    );
    roots.push(workspace);
    const first = new DaemonStore(root);
    first.initialize();
    const task = first.createTask({
      cwd: workspace,
      prompt: "lease",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    const firstAttempt = first.claimTask(task.id);
    const staleLease = firstAttempt.owner?.leaseId;
    expect(staleLease).toMatch(/^lease_[a-f0-9]{32}$/);
    if (!staleLease) throw new Error("first attempt did not receive a lease");

    const restarted = new DaemonStore(root);
    restarted.initialize();
    expireLease(root, firstAttempt);
    restarted.resumeTask(task.id);
    expect(() => first.finishTask(task.id, "completed", { ownerLeaseId: staleLease })).toThrow(
      /stale/,
    );
    expect(restarted.getTask(task.id)?.state).toBe("queued");
    const secondAttempt = restarted.claimTask(task.id);
    const currentLease = secondAttempt.owner?.leaseId;
    expect(currentLease).toMatch(/^lease_[a-f0-9]{32}$/);
    if (!currentLease)
      throw new Error("second attempt did not receive a lease");
    expect(currentLease).not.toBe(staleLease);

    expect(() =>
      first.finishTask(task.id, "completed", {
        ownerLeaseId: staleLease,
      })
    ).toThrow(/stale or missing ownership lease/);
    expect(first.appendEvent(task.id, "stale_update", {}, staleLease)).toBe(
      undefined,
    );
    expect(
      restarted.finishTask(task.id, "completed", {
        ownerLeaseId: currentLease,
      }).state,
    ).toBe("completed");
  });

  it("preserves live transition ownership independently of file age and rejects an expired lease while contended", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-lock-"));
    roots.push(root);
    const workspace = mkdtempSync(
      join(tmpdir(), "cobun-daemon-lock-workspace-"),
    );
    roots.push(workspace);
    const store = new DaemonStore(root);
    store.initialize();
    const task = store.createTask({
      cwd: workspace,
      prompt: "lock",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    const lockPath = join(root, "tasks", "transitions.sqlite");
    const release = tryAcquireLocalWriterLock(lockPath)!;
    const stale = new Date(Date.now() - 60_000);
    utimesSync(lockPath, stale, stale);
    try {
      expect(() => store.claimTask(task.id)).toThrow(/busy in another process/);
    } finally {
      release();
    }
    const running = store.claimTask(task.id);
    expect(running.state).toBe("running");
    expireLease(root, running);
    const unlock = tryAcquireLocalWriterLock(lockPath)!;
    try {
      expect(store.ownsTask(task.id, running.owner!.leaseId!)).toBe(false);
    } finally {
      unlock();
    }
  });

  it("contains a damaged execution guard to its own task and persists a failure receipt", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-guard-"));
    roots.push(root);
    const store = new DaemonStore(root);
    store.initialize();
    const input = {
      cwd: root,
      prompt: "fixture",
      options: { fullAccess: false, fullAccessConfirmed: false },
    };
    const broken = store.createTask(input);
    writeFileSync(join(root, "tasks", broken.id + ".execution.sqlite"), "damaged");
    expect(store.claimExecution(broken.id)).toBeUndefined();
    expect(store.getTask(broken.id)).toMatchObject({
      state: "failed",
      failureCode: "runner_error",
    });
    expect(store.readEvents(broken.id).events.at(-1)?.type).toBe("daemon_task_terminal");
    store.removeTask(broken.id);
    const restarted = new DaemonStore(root);
    restarted.initialize();
    expect(restarted.claimTask(restarted.createTask(input).id).state).toBe("running");
  });

  it("creates a persistent constant-time-comparable token", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-daemon-token-"));
    roots.push(root);
    const path = join(root, "token");
    const store = new DaemonTokenStore(path);
    const token = store.loadOrCreate();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(store.loadOrCreate()).toBe(token);
    expect(store.matches(`Bearer ${token}`, token)).toBe(false);
    expect(store.matches(token, token)).toBe(true);
    expect(existsSync(path)).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "never follows a symlinked event journal",
    () => {
      const root = mkdtempSync(join(tmpdir(), "cobun-daemon-journal-"));
      roots.push(root);
      const workspace = mkdtempSync(
        join(tmpdir(), "cobun-daemon-journal-workspace-"),
      );
      roots.push(workspace);
      const store = new DaemonStore(root);
      store.initialize();
      const task = store.createTask({
        cwd: workspace,
        prompt: "safe",
        options: { fullAccess: false, fullAccessConfirmed: false },
      });
      const outside = join(root, "outside.log");
      writeFileSync(outside, "must remain untouched\n");
      symlinkSync(outside, join(root, "tasks", `${task.id}.events.jsonl`));

      expect(() => store.appendEvent(task.id, "unsafe_write")).toThrow(
        /regular file/,
      );
      expect(readFileSync(outside, "utf8")).toBe("must remain untouched\n");
    },
  );
});
