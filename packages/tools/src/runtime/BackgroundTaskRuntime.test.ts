import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import path from "path";
import { WorkspaceCommandFence } from "@cobun-oven/shared";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { performance } from "perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { BackgroundTaskRuntime } from "./BackgroundTaskRuntime.js";

const runtimes: BackgroundTaskRuntime[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
});

describe("BackgroundTaskRuntime", () => {
  it("pins the exact command, environment, argv and session before workspace admission", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "cobun-pinned-command-"));
    const runtime = track(
      new BackgroundTaskRuntime({
        workspaceRoot: cwd,
        workspaceFence: new WorkspaceCommandFence(cwd),
      }),
    );
    const request = {
      cwd,
      sessionId: "original",
      command: "fixture",
      invocation: {
        file: process.execPath,
        args: ["-e", "process.stdout.write(process.env.TEST_VALUE)"],
      },
      environment: { TEST_VALUE: "pinned" },
      sandbox: { mode: "off" as const, network: "inherit" as const },
    };
    try {
      const launch = runtime.startCommand(request);
      request.sessionId = "other";
      request.command = "swapped";
      request.invocation.args[1] = "process.exit(1)";
      request.environment.TEST_VALUE = "swapped";
      const first = await launch;
      const [done] = await runtime.getTasks("original", { taskIds: [first.id], waitMs: 5000 });
      expect(done).toMatchObject({
        sessionId: "original",
        command: "fixture",
        status: "completed",
        stdout: "pinned",
      });
      const [notice] = runtime.pendingNotifications("original");
      notice.status = "failed";
      expect(runtime.pendingNotifications("original")[0].status).toBe("completed");
    } finally {
      await runtime.dispose();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
  it("keeps receipt recovery available after shutdown without reopening process admission", async () => {
    const recover = vi.fn(() => []);
    const runtime = track(
      new BackgroundTaskRuntime({
        workspaceRoot: process.cwd(),
        journal: () => ({ record() {}, acknowledge() {}, recover }),
      }),
    );
    await runtime.dispose();
    runtime.restoreSession("recovery", new Set());
    expect(recover).toHaveBeenCalledOnce();
    await expect(
      runtime.startCommand({ command: "fixture", sessionId: "recovery", cwd: process.cwd() }),
    ).rejects.toThrow("disposed");
  });
  it("does not reopen an old turn after session closure", async () => {
    const runtime = track(new BackgroundTaskRuntime({ workspaceRoot: process.cwd() }));
    await runtime.withRunScope("old", undefined, async () => {
      await runtime.cancelSession("old");
      await expect(
        runtime.startCommand({
          sessionId: "old",
          cwd: process.cwd(),
          command: nodeCommand("process.exit(1)"),
        }),
      ).rejects.toThrow();
    });
    expect(runtime.listWorkspaceTaskSummaries()).toEqual([]);
  });
  it("keeps the last recovery snapshot intact if a later batch has duplicate records", () => {
    const task = {
      id: "bg_0000000000000002",
      sessionId: "a",
      cwd: process.cwd(),
      command: "saved",
      status: "completed" as const,
      stdout: "ok",
      stderr: "",
      startedAt: new Date().toISOString(),
      durationMs: 1,
      exitCode: 0,
      outputBytes: 2,
      droppedOutputBytes: 0,
      outputTruncated: false,
    };
    const records = [{ task, notify: true }];
    const runtime = track(
      new BackgroundTaskRuntime({
        workspaceRoot: process.cwd(),
        journal: () => ({ record() {}, acknowledge() {}, recover: () => records }),
      }),
    );
    runtime.restoreSession("a", new Set());
    task.stdout = "changed";
    records.push({ task, notify: true });
    expect(() => runtime.restoreSession("a", new Set())).toThrow("Invalid recovered");
    expect(runtime.listTasks("a")[0].stdout).toBe("ok");
    expect(runtime.pendingNotifications("a")).toHaveLength(1);
  });

  it("checks authorization after waiting for the workspace and before dispatch", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "cobun-bg-policy-"));
    const fence = new WorkspaceCommandFence(cwd);
    const runtime = track(new BackgroundTaskRuntime({ workspaceRoot: cwd, workspaceFence: fence }));
    let authorized = true;
    try {
      const launch = runtime.startCommand({
        cwd,
        sessionId: "revoked",
        command: nodeCommand("require('node:fs').writeFileSync('started','yes')"),
        beforeSpawn() {
          if (!authorized) throw Error("revoked");
        },
      });
      authorized = false;
      await expect(launch).rejects.toThrow("revoked");
      expect(existsSync(path.join(cwd, "started"))).toBe(false);
    } finally {
      await runtime.dispose();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("cancels pending launches before they acquire the session or start a process", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "cobun-bg-pending-"));
    const fence = new WorkspaceCommandFence(cwd);
    const reservation = fence.reserve();
    const guardian = new DatabaseSync(reservation.file);
    const retainSession = vi.fn(() => () => {});
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: cwd, workspaceFence: fence, retainSession }),
    );
    try {
      guardian.exec("BEGIN IMMEDIATE");
      reservation.release();
      const launch = (sessionId: string) => runtime.startCommand({
        cwd,
        sessionId,
        command: nodeCommand("require('node:fs').writeFileSync('started','yes')"),
      });
      const cancelled = expect(launch("closing")).rejects.toThrow();
      const disposed = expect(launch("other")).rejects.toThrow();
      await runtime.cancelSession("closing");
      await cancelled;
      await runtime.dispose();
      await disposed;
      guardian.exec("ROLLBACK");
      await fence.wait();
      expect(retainSession).not.toHaveBeenCalled();
      expect(runtime.listWorkspaceTaskSummaries()).toEqual([]);
      expect(existsSync(path.join(cwd, "started"))).toBe(false);
    } finally {
      guardian.close();
      reservation.release();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("isolates failed terminal persistence and only resumes its session after durable recovery", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "cobun-bg-persist-"));
    let full = true;
    const recorded: string[] = [];
    const runtime = track(new BackgroundTaskRuntime({
      workspaceRoot: cwd,
      maxConcurrentTasks: 1,
      maxRetainedTasks: 2,
      journal: session => ({
        record(task) {
          if (session === "a" && full && task.status !== "running") throw Error("disk full");
          recorded.push(session + ":" + task.status);
        },
        recover: () => [],
        acknowledge() {},
      }),
    }));
    const launch = async (sessionId: string) => {
      const task = await runtime.startCommand({
        cwd,
        sessionId,
        command: nodeCommand("process.exit(0)"),
      });
      const [result] = await runtime.getTasks(sessionId, { taskIds: [task.id], waitMs: 8000 });
      expect(result.status).toBe("completed");
    };
    try {
      await launch("a");
      await expect(launch("a")).rejects.toThrow("disk full");
      await launch("b");
      await launch("b");
      full = false;
      await launch("a");
      expect(recorded.filter(item => item.startsWith("a:"))).toEqual([
        "a:running",
        "a:completed",
        "a:running",
        "a:completed",
      ]);
    } finally {
      full = false;
      await runtime.dispose();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("rejects dispatch when its durable launch receipt cannot be written", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "cobun-bg-admission-"));
    let held = 0;
    const runtime = track(new BackgroundTaskRuntime({
      workspaceRoot: cwd,
      retainSession: () => {
        held++;
        return () => {
          held--;
        };
      },
      journal: () => ({
        record() {
          throw Error("storage unavailable");
        },
        recover: () => [],
        acknowledge() {},
      }),
    }));
    try {
      await expect(
        runtime.startCommand({
          cwd,
          sessionId: "fixture",
          command: nodeCommand("require('node:fs').writeFileSync('started','yes')"),
        }),
      ).rejects.toThrow("storage unavailable");
      await runtime.dispose();
      expect(held).toBe(0);
      expect(runtime.listWorkspaceTaskSummaries()).toEqual([]);
      expect(existsSync(path.join(cwd, "started"))).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("publishes the worker exit code after retiring children with independent output", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "cobun-bg-tree-"));
    const runtime = track(new BackgroundTaskRuntime({ workspaceRoot: cwd }));
    try {
      writeFileSync(
        path.join(cwd, "child.cjs"),
        `
        const fs = require("node:fs");
        const lock = new (require("node:sqlite").DatabaseSync)("held.db");
        lock.exec("BEGIN EXCLUSIVE; CREATE TABLE held(id INTEGER)");
        fs.writeFileSync("ready", "ready");
        setTimeout(() => process.exit(), 8000);
      `,
      );
      writeFileSync(
        path.join(cwd, "parent.cjs"),
        `
        const fs = require("node:fs");
        const child = require("node:child_process").spawn(process.execPath, ["child.cjs"], {stdio:"ignore"});
        child.unref();
        const timer = setInterval(() => {
          if (fs.existsSync("ready")) { clearInterval(timer); process.exitCode = 7; }
        }, 10);
      `,
      );
      const task = await runtime.startCommand({
        cwd,
        sessionId: "a",
        command: "node parent.cjs",
        invocation: { file: process.execPath, args: ["parent.cjs"] },
        sandbox: { mode: "off", network: "inherit" },
      });
      const [done] = await runtime.getTasks("a", { taskIds: [task.id], waitMs: 5000 });
      expect(done).toMatchObject({ status: "failed", exitCode: 7 });
      expect(existsSync(path.join(cwd, "ready"))).toBe(true);
      const lock = new DatabaseSync(path.join(cwd, "held.db"));
      try {
        lock.exec("BEGIN EXCLUSIVE; ROLLBACK");
      } finally {
        lock.close();
      }
    } finally {
      await runtime.dispose();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("closes a session once and drops its output without disturbing a sibling", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd(), terminateGraceMs: 100 }),
    );
    const request = {
      cwd: process.cwd(),
      sessionId: "closing",
      command: nodeCommand("setTimeout(()=>{},10000)"),
    };
    const original = await runtime.startCommand(request);
    const sibling = await runtime.startCommand({ ...request, sessionId: "sibling" });
    const closing = runtime.cancelSession("closing");
    expect(runtime.cancelSession("closing")).toBe(closing);
    await expect(runtime.startCommand(request)).rejects.toThrow("session is closing");
    await closing;
    expect(runtime.listWorkspaceTaskSummaries().map(task => task.id)).toEqual([sibling.id]);
    expect(runtime.drainNotifications("closing")).toEqual([]);
    await expect(runtime.getTasks("closing", { taskIds: [original.id] })).rejects.toThrow(
      "not found",
    );
  });

  it("returns an already finished member of a mixed wait-any selection immediately", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd(), terminateGraceMs: 100 }),
    );
    const cwd = process.cwd(), sessionId = "mixed";
    const done = await runtime.startCommand({
      cwd,
      sessionId,
      command: nodeCommand("process.exit(0)"),
    });
    await runtime.getTasks(sessionId, { taskIds: [done.id], waitMs: 5000 });
    const running = await runtime.startCommand({
      cwd,
      sessionId,
      command: nodeCommand("setTimeout(()=>{},10000)"),
    });
    const before = performance.now();
    const result = await runtime.getTasks(sessionId, {
      taskIds: [done.id, running.id],
      waitFor: "any",
      waitMs: 4000,
    });
    expect(performance.now() - before).toBeLessThan(1000);
    expect(result.map(t => t.status)).toEqual(["completed", "running"]);
  });

  it("preserves literal host argv without duplicating foreground completion notifications", async () => {
    const onEvent = vi.fn();
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd(), onEvent }),
    );
    const literal = "file with spaces; & echo unexpected";
    const started = await runtime.startCommand({
      command: "host-resolved verification command",
      invocation: {
        file: process.execPath,
        args: ["-e", "console.log(process.argv[1])", literal],
      },
      notifyOnCompletion: false,
      cwd: process.cwd(),
      sessionId: "foreground",
    });
    const [completed] = await runtime.getTasks("foreground", {
      taskIds: [started.id],
      waitMs: 10_000,
    });
    expect(completed.status).toBe("completed");
    expect(completed.stdout.trim()).toBe(literal);
    expect(runtime.drainNotifications("foreground")).toEqual([]);
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "completed" }),
    );
  });

  it("returns immediately and captures a completed command", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd() }),
    );
    const startedAt = performance.now();
    const started = await runtime.startCommand({
      command: nodeCommand("setTimeout(() => console.log('ready'), 5000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });

    expect(started.status).toBe("running");
    expect(performance.now() - startedAt).toBeLessThan(4_000);

    const [completed] = await runtime.getTasks("session-a", {
      taskIds: [started.id],
      waitMs: 10_000,
    });
    expect(completed).toMatchObject({
      status: "completed",
      exitCode: 0,
    });
    expect(completed.stdout).toContain("ready");
  });

  it("bounds retained output and reports dropped bytes", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({
        workspaceRoot: process.cwd(),
        maxOutputBytes: 16 * 1024,
      }),
    );
    const started = await runtime.startCommand({
      command: nodeCommand("process.stdout.write('x'.repeat(40000))"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });

    const [completed] = await runtime.getTasks("session-a", {
      taskIds: [started.id],
      waitMs: 10_000,
    });
    expect(completed.status).toBe("completed");
    expect(Buffer.byteLength(completed.stdout, "utf8")).toBeLessThanOrEqual(
      16 * 1024,
    );
    expect(completed.outputTruncated).toBe(true);
    expect(completed.droppedOutputBytes).toBeGreaterThan(0);
  });

  it("stops only the owning turn and prevents that turn's late callbacks from launching", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd(), terminateGraceMs: 100 }),
    );
    const start = (sessionId: string) =>
      runtime.startCommand({
        sessionId,
        cwd: process.cwd(),
        command: nodeCommand("setTimeout(() => {}, 30000)"),
      });
    const keep = await runtime.withRunScope("same", undefined, () => start("same"));
    const sibling = await runtime.withRunScope("other", undefined, () => start("other"));
    const owner = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let late!: Promise<unknown>;
    const cancelled = await runtime.withRunScope("same", owner.signal, async () => {
      const task = await start("same");
      late = gate.then(() => start("same"));
      owner.abort();
      return task.id;
    });
    release();
    await expect(late).rejects.toThrow();
    const status = (session: string, id: string) =>
      runtime.listTaskSummaries(session).find(t => t.id === id)?.status;
    expect(status("same", cancelled)).toBe("killed");
    expect(status("same", keep.id)).toBe("running");
    expect(status("other", sibling.id)).toBe("running");
    await expect(runtime.killTask("same", sibling.id)).rejects.toThrow("not found");
  });

  it("lists lightweight metadata without command or retained output", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd() }),
    );
    const started = await runtime.startCommand({
      command: nodeCommand("console.log('private output')"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });
    const [completed] = await runtime.getTasks("session-a", {
      taskIds: [started.id],
      waitMs: 10_000,
    });
    expect(completed.status).toBe("completed");

    const [summary] = runtime.listTaskSummaries("session-a");
    expect(summary).toMatchObject({ id: started.id, status: "completed" });
    expect(summary).not.toHaveProperty("command");
    expect(summary).not.toHaveProperty("cwd");
    expect(summary).not.toHaveProperty("stdout");
    expect(summary).not.toHaveProperty("stderr");
  });

  it("exposes only declared summary fields for a recovered task", async () => {
    const task = {
      id: "bg_0000000000000001",
      sessionId: "restored",
      cwd: process.cwd(),
      command: "private command",
      stdout: "private output",
      stderr: "",
      futurePrivateField: "internal",
      status: "outcome_unknown" as const,
      startedAt: new Date().toISOString(),
      durationMs: null,
      exitCode: null,
      outputBytes: 0,
      droppedOutputBytes: 0,
      outputTruncated: false,
      outputUnavailable: true,
    };
    const runtime = track(new BackgroundTaskRuntime({
      workspaceRoot: process.cwd(),
      journal: () => ({ recover: () => [{ task, notify: false }], record() {}, acknowledge() {} }),
    }));
    runtime.restoreSession(task.sessionId, new Set());
    const [summary] = runtime.listWorkspaceTaskSummaries();
    expect(summary).toMatchObject({ id: task.id, outputUnavailable: true });
    for (const field of ["command", "cwd", "stdout", "stderr", "futurePrivateField"])
      expect(summary).not.toHaveProperty(field);
    const [receipt] = await runtime.getTasks(task.sessionId, { taskIds: [task.id] });
    expect(receipt.stdout).toBe(task.stdout);
  });

  it("projects workspace metadata without weakening session-scoped access", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd() }),
    );
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const first = await runtime.startCommand({
      command: nodeCommand("setTimeout(() => {}, 1000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });
    const second = await runtime.startCommand({
      command: nodeCommand("setTimeout(() => {}, 1000)"),
      cwd: process.cwd(),
      sessionId: "session-b",
    });
    vi.restoreAllMocks();

    expect(runtime.listWorkspaceTaskSummaries().map((task) => task.id)).toEqual(
      [second.id, first.id],
    );
    expect(
      runtime.listTaskSummaries("session-a").map((task) => task.id),
    ).toEqual([first.id]);
    await expect(
      runtime.getTasks("session-a", { taskIds: [second.id] }),
    ).rejects.toThrow("not found in this session");
  });

  it("returns when any selected task settles without waiting for the slowest", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({
        workspaceRoot: process.cwd(),
        terminateGraceMs: 100,
      }),
    );
    const fast = await runtime.startCommand({
      command: nodeCommand("setTimeout(() => {}, 30000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });
    const slow = await runtime.startCommand({
      command: nodeCommand("setTimeout(() => {}, 30000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });

    const waiting = runtime.getTasks("session-a", {
      taskIds: [fast.id, slow.id],
      waitMs: 30_000,
      waitFor: "any",
    });
    const stopped = await runtime.killTask("session-a", fast.id);
    const tasks = await waiting;

    expect(stopped.status).toBe("killed");
    expect(tasks[0].status).toBe("killed");
    expect(tasks[1].status).toBe("running");
  });

  it("enforces the configured active-task limit", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({
        workspaceRoot: process.cwd(),
        maxConcurrentTasks: 1,
      }),
    );
    await runtime.startCommand({
      command: nodeCommand("setTimeout(() => {}, 2000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });

    await expect(
      runtime.startCommand({
        command: nodeCommand("console.log('second')"),
        cwd: process.cwd(),
        sessionId: "session-a",
      }),
    ).rejects.toThrow("Background task limit reached (1)");
  });

  it("kills a running process tree idempotently", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({
        workspaceRoot: process.cwd(),
        terminateGraceMs: 250,
      }),
    );
    const started = await runtime.startCommand({
      command: nodeCommand("setInterval(() => {}, 1000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });

    const killed = await runtime.killTask("session-a", started.id);
    expect(killed.status).toBe("killed");
    await expect(
      runtime.killTask("session-a", started.id),
    ).resolves.toMatchObject({ status: "killed" });
  });

  it.runIf(process.platform !== "win32")(
    "preserves the timeout result when kill and disposal overlap",
    async () => {
      const runtime = track(new BackgroundTaskRuntime({
        workspaceRoot: process.cwd(),
        terminateGraceMs: 2_000,
      }));
      const sessionId = "timeout-race";
      const started = await runtime.startCommand({
        command: "timeout and stop test",
        invocation: {
          file: process.execPath,
          args: [
            "-e",
            "process.on('SIGTERM', () => console.log('stopping')); setInterval(() => {}, 1000)",
          ],
        },
        cwd: process.cwd(),
        sessionId,
        timeoutMs: 1_500,
      });
      const expires = performance.now() + 6_000;
      let timedOut = false;
      while (!timedOut && performance.now() < expires) {
        const [task] = await runtime.getTasks(sessionId, { taskIds: [started.id] });
        timedOut = task.stdout.includes("stopping");
        if (!timedOut) await delay(20);
      }
      expect(timedOut).toBe(true);

      const killed = runtime.killTask(sessionId, started.id);
      const disposal = runtime.dispose();
      expect(runtime.dispose()).toBe(disposal);
      expect((await killed).status).toBe("timed_out");
      await disposal;
      expect(runtime.drainNotifications(sessionId)).toHaveLength(1);
    },
  );

  it("isolates task lookup by session", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd() }),
    );
    const started = await runtime.startCommand({
      command: nodeCommand("setTimeout(() => {}, 1000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });

    await expect(
      runtime.getTasks("session-b", { taskIds: [started.id] }),
    ).rejects.toThrow("not found in this session");
  });

  it("lets user cancellation interrupt a bounded background wait", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd() }),
    );
    const started = await runtime.startCommand({
      command: nodeCommand("setTimeout(() => {}, 5000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });
    const controller = new AbortController();
    const waiting = runtime.getTasks(
      "session-a",
      { taskIds: [started.id], waitMs: 30_000 },
      controller.signal,
    );

    controller.abort();

    await expect(waiting).resolves.toEqual([
      expect.objectContaining({ id: started.id, status: "running" }),
    ]);
  });

  it("rejects a working directory outside the runtime workspace", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd() }),
    );

    await expect(
      runtime.startCommand({
        command: nodeCommand("console.log('escape')"),
        cwd: path.resolve(process.cwd(), ".."),
        sessionId: "session-a",
      }),
    ).rejects.toThrow("outside workspace boundary");
  });

  it("emits one completion notification and reaps tasks on dispose", async () => {
    const events: string[] = [];
    const runtime = track(
      new BackgroundTaskRuntime({
        workspaceRoot: process.cwd(),
        terminateGraceMs: 250,
        onEvent: (event) => events.push(event.type),
      }),
    );
    const started = await runtime.startCommand({
      command: nodeCommand("setInterval(() => {}, 1000)"),
      cwd: process.cwd(),
      sessionId: "session-a",
    });

    await runtime.dispose();

    expect(events).toEqual(["started", "completed"]);
    expect(runtime.listTasks("session-a")[0]).toMatchObject({
      id: started.id,
      status: "killed",
    });
    expect(runtime.drainNotifications("session-a")).toHaveLength(1);
    expect(runtime.drainNotifications("session-a")).toHaveLength(0);
  });

  it("delivers bounded UTF-8 stdin when requested", async () => {
    const runtime = track(
      new BackgroundTaskRuntime({ workspaceRoot: process.cwd() }),
    );
    const started = await runtime.startCommand({
      command: nodeCommand(
        "const fs = require('fs'); process.stdout.write(fs.readFileSync(0, 'utf8'));",
      ),
      cwd: process.cwd(),
      sessionId: "session-stdin",
      stdin: JSON.stringify({ event: "preToolUse", tool: "apply_patch" }),
    });
    const [done] = await runtime.getTasks("session-stdin", {
      taskIds: [started.id],
      waitMs: 5_000,
    });
    expect(done?.status).toBe("completed");
    expect(done?.stdout).toBe('{"event":"preToolUse","tool":"apply_patch"}');
  });
});

function track(runtime: BackgroundTaskRuntime): BackgroundTaskRuntime {
  runtimes.push(runtime);
  return runtime;
}

function nodeCommand(script: string): string {
  const encoded = Buffer.from(script, "utf8").toString("base64");
  if (process.platform === "win32") {
    const executable = process.execPath.replace(/'/g, "''");
    return `& '${executable}' -e "eval(Buffer.from('${encoded}','base64').toString())"`;
  }
  const escapedExecutable = process.execPath.replace(/[\\"$`]/g, "\\$&");
  return `"${escapedExecutable}" -e "eval(Buffer.from('${encoded}','base64').toString())"`;
}
