import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../../scripts/testing/support.mjs";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "os";
import { join } from "path";
import { tryAcquireLocalLock } from "@cobun-oven/shared";
import { ConfigSchema } from "@cobun-oven/config";
import type { AgentLoopRunOutcome } from "@cobun-oven/core";
import type { CustomCommand } from "../../commands/customCommands.js";
import { runStructuredWorkflow } from "./WorkflowRunner.js";
import { WorkflowStagesSchema } from "./WorkflowSchema.js";
import { WorkflowStore } from "./WorkflowStore.js";

describe("structured workflow gates and recovery", () => {
  let cwd: string;
  const command: CustomCommand = {
    name: "inspect",
    description: "Inspect",
    template: "Task: $ARGUMENTS",
    source: "project",
    filePath: "inspect.md",
    stages: WorkflowStagesSchema.parse([
      {
        id: "inspect",
        title: "Inspect",
        prompt: "Inspect only",
        artifacts: ["analysis.md"],
      },
      {
        id: "review",
        title: "Review",
        prompt: "Review only",
        artifacts: ["review.md"],
      },
    ]),
  };
  const completed: AgentLoopRunOutcome = {
    status: "completed",
    sessionId: "session",
    attempts: 1,
  };
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-stages-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  });
  const options = () => ({
    cwd,
    command,
    config: ConfigSchema.parse({}).skills,
    sessionId: "session",
    signal: new AbortController().signal,
  });

  it("persists failure, skips completed stages on resume and verifies artifacts", async () => {
    const execute = vi.fn(async (_prompt, stage) => {
      if (stage.id === "inspect")
        writeFileSync(join(cwd, "analysis.md"), "evidence");
      return completed;
    });
    const run = await runStructuredWorkflow({ ...options(), execute });
    expect(run.status).toBe("failed");
    expect(run.stages.map((stage) => stage.status)).toEqual([
      "completed",
      "failed",
    ]);
    expect(new WorkflowStore(cwd).read(run.id)).toEqual(run);
    execute.mockImplementation(async (_prompt, stage) => {
      expect(stage.id).toBe("review");
      const persisted = new WorkflowStore(cwd).read(run.id);
      expect(persisted.stages[1].status).toBe("running");
      writeFileSync(join(cwd, "review.md"), "review evidence");
      return completed;
    });
    expect(
      (await runStructuredWorkflow({ ...options(), resumeId: run.id, execute }))
        .status,
    ).toBe("completed");
    expect(execute).toHaveBeenCalledTimes(3);
    writeFileSync(join(cwd, "analysis.md"), "changed");
    await expect(
      runStructuredWorkflow({ ...options(), resumeId: run.id, execute }),
    ).rejects.toThrow("artifact changed");
    expect(execute).toHaveBeenCalledTimes(3);
  });
  it("does not trust a model completion without a passing verification receipt", async () => {
    const execute = vi.fn(async () => completed);
    const run = await runStructuredWorkflow({
      ...options(),
      command: {
        ...command,
        stages: WorkflowStagesSchema.parse([
          { id: "verify", title: "Verify", prompt: "Test", verification: true },
        ]),
      },
      execute,
    });
    expect(run.status).toBe("failed");
    expect(run.stages[0].error).toContain("passing verification evidence");
  });
  it("never advances after abort, even when the model returns completion", async () => {
    const abort = new AbortController();
    const execute = vi.fn(async () => {
      abort.abort();
      return completed;
    });
    const run = await runStructuredWorkflow({
      ...options(),
      signal: abort.signal,
      execute,
    });
    expect(run.status).toBe("interrupted");
    expect(run.stages[1].status).toBe("pending");
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it("observes a killed stage and resumes only unfinished work while preserving completed receipts", async () => {
    const entry = new URL("./WorkflowRunner.ts", import.meta.url).href;
    const child = spawn(process.execPath, [
      "--import",
      new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href,
      "--input-type=module",
      "-e",
      `
        import { runStructuredWorkflow } from ${JSON.stringify(entry)};
        import { appendFileSync, writeFileSync } from "node:fs";
        import { join } from "node:path";
        const options = JSON.parse(process.argv[1]);
        await runStructuredWorkflow({ ...options, signal: new AbortController().signal,
          async execute(_, stage) {
            appendFileSync(join(options.cwd, "dispatches"), stage.id + "\\n");
            if (stage.id === "inspect") {
              writeFileSync(join(options.cwd, "analysis.md"), "first stage");
              return { status: "completed", sessionId: options.sessionId, attempts: 1 };
            }
            process.send("waiting");
            await new Promise(resolve => setTimeout(resolve, 30000));
            throw new Error("The worker was not stopped in time.");
          }
        });
      `,
      JSON.stringify(options()),
    ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const exit = once(child, "exit");
    const store = new WorkflowStore(cwd);
    let id = "";
    try {
      const [message] = await Promise.race([
        once(child, "message", { signal: AbortSignal.timeout(10000) }),
        exit,
      ]);
      expect(message).toBe("waiting");
      id = readdirSync(join(cwd, ".cobun/workflow-runs")).find(name => name.startsWith("wf_"))!
        .slice(0, -5);
      expect(store.status(id).stages.map(stage => stage.status)).toEqual(["completed", "running"]);
    } finally {
      child.kill("SIGKILL");
      await exit;
    }
    expect(store.read(id).status).toBe("running");
    const releaseOther = store.acquireRun("wf_00000000-0000-4000-8000-000000000001", false);
    const releaseObserver = tryAcquireLocalLock(
      join(cwd, ".cobun", "workflow-runs", ".ownership", id + ".sqlite"),
      "read",
    );
    try {
      expect(releaseObserver).toBeDefined();
      expect(store.status(id).status).toBe("interrupted");
    } finally {
      releaseObserver?.();
      releaseOther();
    }
    const interrupted = store.status(id);
    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.stages.map(stage => stage.status)).toEqual(["completed", "interrupted"]);
    const execute = vi.fn(async () => {
      writeFileSync(join(cwd, "review.md"), "second stage");
      return completed;
    });
    const resumed = await runStructuredWorkflow({ ...options(), resumeId: id, execute });
    expect(resumed.status).toBe("completed");
    expect(resumed.stages.map(stage => stage.attempts)).toEqual([1, 2]);
    expect(readFileSync(join(cwd, "dispatches"), "utf8").trim().split("\n")).toEqual([
      "inspect",
      "review",
    ]);
    expect(execute).toHaveBeenCalledOnce();
    const save = vi.spyOn(WorkflowStore.prototype, "save");
    expect(await runStructuredWorkflow({ ...options(), resumeId: id, execute })).toEqual(resumed);
    expect(save).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledOnce();
  });

  it("reads orphaned legacy records without taking over a live owner or deleting its evidence", async () => {
    const store = new WorkflowStore(cwd);
    const run = await runStructuredWorkflow({ ...options(), execute: async () => completed });
    run.status = "running";
    run.stages[0].status = "running";
    store.save(run);
    const directory = join(cwd, ".cobun", "workflow-runs");
    rmSync(join(directory, ".ownership"), { recursive: true });
    const ownerPath = join(directory, "owner.json");
    const owner = JSON.stringify({
      pid: process.pid,
      token: "00000000-0000-4000-8000-000000000002",
    });
    writeFileSync(ownerPath, owner);
    expect(store.status(run.id).status).toBe("running");
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("dead"), { code: "ESRCH" });
    });
    expect(store.status(run.id).status).toBe("interrupted");
    expect(readFileSync(ownerPath, "utf8")).toBe(owner);
    expect(store.read(run.id).status).toBe("running");
  });

  it("refuses inconsistent completion and mismatched record identities before dispatch", async () => {
    const store = new WorkflowStore(cwd);
    const execute = vi.fn(async () => completed);
    const run = await runStructuredWorkflow({ ...options(), execute });
    execute.mockClear();
    run.status = "completed";
    store.save(run);
    await expect(runStructuredWorkflow({ ...options(), resumeId: run.id, execute })).rejects
      .toThrow("unfinished stages");
    const otherId = "wf_00000000-0000-4000-8000-000000000001";
    writeFileSync(join(cwd, ".cobun/workflow-runs", otherId + ".json"), JSON.stringify(run));
    await expect(runStructuredWorkflow({ ...options(), resumeId: otherId, execute })).rejects
      .toThrow("run ID");
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects changed definitions, sessions and cancellation without invoking the model", async () => {
    const execute = vi.fn(async () => completed);
    const run = await runStructuredWorkflow({ ...options(), execute });
    execute.mockClear();
    await expect(
      runStructuredWorkflow({
        ...options(),
        resumeId: run.id,
        sessionId: "other",
        execute,
      }),
    ).rejects.toThrow("original session");
    await expect(
      runStructuredWorkflow({
        ...options(),
        resumeId: run.id,
        command: { ...command, template: "changed" },
        execute,
      }),
    ).rejects.toThrow("definition changed");
    run.status = "cancelled";
    new WorkflowStore(cwd).save(run);
    await expect(
      runStructuredWorkflow({ ...options(), resumeId: run.id, execute }),
    ).rejects.toThrow("cancelled");
    expect(execute).not.toHaveBeenCalled();
  });
  it("blocks missing stage dependencies before executing", async () => {
    const execute = vi.fn(async () => completed);
    const stages = command.stages!.map((stage) => ({
      ...stage,
      skills: ["missing-skill"],
    }));
    const run = await runStructuredWorkflow({
      ...options(),
      command: { ...command, stages },
      execute,
    });
    expect(run.status).toBe("failed");
    expect(run.stages[0].error).toContain("Missing Skills");
    expect(execute).not.toHaveBeenCalled();
  });
  it("serializes owners and releases locks after model exceptions", async () => {
    const store = new WorkflowStore(cwd);
    const release = store.acquire(false);
    expect(() => store.acquire(true)).toThrow("owner");
    release();
    const run = await runStructuredWorkflow({
      ...options(),
      execute: async () => {
        throw new Error("provider unavailable");
      },
    });
    expect(run.status).toBe("failed");
    store.acquire(false)();
  });
  it("recovers a dead owner only with explicit recovery", () => {
    const store = new WorkflowStore(cwd);
    store.acquire(false)();
    writeFileSync(
      join(cwd, ".cobun/workflow-runs/owner.json"),
      JSON.stringify({
        pid: 999999,
        token: ["4f9dc5ed", "b5f8", "407b", "9b58", "a6e43dbe06ca"].join("-"),
      }),
    );
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("dead"), { code: "ESRCH" });
    });
    expect(() => store.acquire(false)).toThrow("owner");
    store.acquire(true)();
    store.acquire(false)();
  });

  it("can acquire the workflow lock after its process is killed", async () => {
    const store = new WorkflowStore(cwd);
    store.acquire(false)();
    const lock = join(cwd, ".cobun", "workflow-runs", "owner.sqlite");
    const child = spawn(process.execPath, [
      "--input-type=module",
      "-e",
      "import { DatabaseSync } from 'node:sqlite'; "
      + "const owner = new DatabaseSync(process.argv[1]); owner.exec('BEGIN IMMEDIATE'); "
      + "console.log('ready'); setInterval(() => {}, 1000);",
      lock,
    ], { stdio: ["ignore", "pipe", "inherit"] });
    const exited = once(child, "exit");
    try {
      const ready = await Promise.race([
        once(child.stdout!, "data"),
        exited.then(() => {
          throw new Error("Workflow owner exited before taking its lock.");
        }),
      ]);
      expect(String(ready[0])).toContain("ready");
      expect(() => store.acquire(true)).toThrow("owner");
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    store.acquire(true)();
  });
  it.each([
    ".git./config",
    "CON.txt",
    "a /b",
    "../escape",
    "/absolute",
    "C:/escape",
    ".cobun/state",
    "a/../../escape",
    "a\\b",
    ".git/config",
  ])("rejects unsafe artifact %s", (path) => {
    expect(
      WorkflowStagesSchema.safeParse([
        { id: "a", title: "A", prompt: "A", artifacts: [path] },
      ]).success,
    ).toBe(false);
  });
  it("rejects duplicate stages, reused artifacts and ungated stages", () => {
    const stage = { id: "a", title: "A", prompt: "A", artifacts: ["a.md"] };
    expect(WorkflowStagesSchema.safeParse([stage, stage]).success).toBe(false);
    expect(
      WorkflowStagesSchema.safeParse([stage, { ...stage, id: "b" }]).success,
    ).toBe(false);
    expect(
      WorkflowStagesSchema.safeParse([{ ...stage, artifacts: [] }]).success,
    ).toBe(false);
    expect(() => new WorkflowStore(cwd).read("../../outside")).toThrow();
  });
  it("stops during asynchronous preflight without starting the model", async () => {
    const abort = new AbortController();
    const execute = vi.fn(async () => completed);
    const pending = runStructuredWorkflow({
      ...options(),
      signal: abort.signal,
      execute,
    });
    abort.abort();
    expect((await pending).status).toBe("interrupted");
    expect(execute).not.toHaveBeenCalled();
  });
  it("rejects junction escapes for runtime state and artifacts", async () => {
    const outside = mkdtempSync(join(tmpdir(), "cobun-outside-"));
    try {
      symlinkSync(outside, join(cwd, ".cobun"), "junction");
      expect(() => new WorkflowStore(cwd).acquire(false)).toThrow();
      rmSync(join(cwd, ".cobun"));
      mkdirSync(join(outside, "reports"));
      writeFileSync(join(outside, "reports", "analysis.md"), "external");
      symlinkSync(join(outside, "reports"), join(cwd, "reports"), "junction");
      const run = await runStructuredWorkflow({
        ...options(),
        command: {
          ...command,
          stages: WorkflowStagesSchema.parse([
            {
              id: "a",
              title: "A",
              prompt: "A",
              artifacts: ["reports/analysis.md"],
            },
          ]),
        },
        execute: async () => completed,
      });
      expect(run.status).toBe("failed");
    } finally {
      rmSync(join(cwd, "reports"), { force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
  it("rejects malformed state and locks without deleting their evidence", () => {
    const store = new WorkflowStore(cwd);
    store.acquire(false)();
    writeFileSync(join(cwd, ".cobun/workflow-runs/owner.json"), "{}");
    expect(() => store.acquire(true)).toThrow("unreadable");
    expect(() => store.acquire(true)).toThrow("unreadable");
    const id = "wf_4f9dc5ed-b5f8-407b-9b58-a6e43dbe06ca";
    writeFileSync(join(cwd, `.cobun/workflow-runs/${id}.json`), "{}");
    expect(() => store.read(id)).toThrow();
  });
});
