import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DaemonClient,
  DaemonServer,
  DaemonStore,
  DaemonTokenStore,
  type DaemonTaskRecord,
} from "@cobun-oven/daemon";
import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { createCliDaemonRunner } from "./DaemonTaskRunner.js";

function queuedTask(cwd: string): DaemonTaskRecord {
  return {
    schemaVersion: 1,
    id: "task_" + "a".repeat(32),
    cwd,
    prompt: "--help",
    options: { fullAccess: false, fullAccessConfirmed: false },
    state: "queued",
    attempt: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    eventCount: 0,
  };
}

it("passes a literal task, skips oversized output and drains a split UTF-8 terminal line without a newline", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-child-output-"));
  try {
    const entry = join(cwd, "fixture.mjs");
    writeFileSync(
      entry,
      `
      if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(["exec","--jsonl","--","--help"])) process.exit(2);
      process.stdout.write("x".repeat(1024*1024+1)+"\\n");
      const msg = Buffer.from(JSON.stringify({type:"agent_completed",payload:{note:"任务",result:{status:"completed",sessionId:"fixture-session"}}}));
      const split=msg.indexOf(Buffer.from("任"))+1;
      process.stdout.write(msg.subarray(0,split));
      setTimeout(()=>process.stdout.write(msg.subarray(split)),15);
    `,
    );
    const notes: unknown[] = [];
    const result = await createCliDaemonRunner(entry).run(queuedTask(cwd), (_type, payload) => {
      notes.push(payload?.note);
    }, new AbortController().signal);
    expect(notes).toEqual(["任务"]);
    expect(result).toMatchObject({ state: "completed", exitCode: 0, sessionId: "fixture-session" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("cancels a running CLI child and ignores its eventual success", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-child-cancel-"));
  try {
    const entry = join(cwd, "fixture.mjs");
    writeFileSync(
      entry,
      `
      process.on("SIGTERM",()=>{console.log(JSON.stringify({type:"agent_completed",payload:{result:{status:"completed"}}}));process.exit(0)});
      console.log(JSON.stringify({type:"ready"}));
      setInterval(()=>{},1000);
    `,
    );
    const abort = new AbortController();
    const result = await createCliDaemonRunner(entry).run(queuedTask(cwd), type => {
      if (type === "ready") abort.abort();
    }, abort.signal);
    expect(result.state).toBe("aborted");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const mode of ["remote cancellation", "owner exit"]) {
  it.skipIf(process.platform === "win32")(
    "keeps retry queued through descendant shutdown after " + mode,
    async () => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-descendant-"));
      const runner = new URL("./DaemonTaskRunner.ts", import.meta.url).href;
      const loader = new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href;
      const launcher = new URL("../../../../shared/src/ownedProcess.ts", import.meta.url).href;
      writeFileSync(
        join(cwd, "writer.mjs"),
        `
      import { writeFileSync, appendFileSync } from "node:fs";
      if (process.env.COBUN_MANAGED_EXECUTION) process.exit(3);
      process.on("SIGTERM", () => writeFileSync("writer-stopping", ""));
      writeFileSync("writer.pid", String(process.pid));
      setInterval(() => appendFileSync("output", "."), 20);
    `,
      );
      writeFileSync(
        join(cwd, "task.mjs"),
        `
      import ${JSON.stringify(loader)};
      const fs = await import("node:fs");
      if (process.argv.at(-1) === "independent" || fs.existsSync("retry-ready")) {
        if (process.argv.at(-1) !== "independent" && JSON.stringify(process.argv.slice(2)) !== JSON.stringify([
          "exec","--jsonl","--resume","sess_daemon-fixture-001","--resume-instruction","msg_user_fixture"
        ])) process.exit(4);
        if (process.argv.at(-1) !== "independent")
          fs.appendFileSync("retry-start", String(fs.statSync("output").size) + "\\n");
        console.log(JSON.stringify({type:"agent_completed",payload:{result:{status:"completed"}}}));
        process.exit(0);
      }
      console.log(JSON.stringify({type:"agent_start",payload:{taskId:"sess_daemon-fixture-001",instructionId:"msg_user_fixture"}}));
      console.log(JSON.stringify({type:"agent_start",payload:{taskId:"sess_nested-fixture-002"}}));
      const {spawnTaskProcess} = await import(${JSON.stringify(launcher)});
      spawnTaskProcess(process.execPath, ["writer.mjs"], {cwd:process.cwd(),env:{...process.env},terminateGraceMs:2000});
      setInterval(() => {}, 1000);
    `,
      );
      writeFileSync(
        join(cwd, "owner.mjs"),
        `
      import {createCliDaemonRunner} from ${JSON.stringify(runner)};
      import {DaemonServer, DaemonStore, DaemonTokenStore} from "@cobun-oven/daemon";
      const server = new DaemonServer({
        store:new DaemonStore("state"), tokenStore:new DaemonTokenStore("token"),
        runner:createCliDaemonRunner("./task.mjs"), maxConcurrentTasks:1, allowedRoots:[process.cwd()],port:0,
      });
      const address = await server.start();
      process.send({baseUrl:"http://127.0.0.1:" + address.port,token:server.getToken()});
      await server.waitForStop();
      process.exit(0);
    `,
      );
      const launch = () => spawn(process.execPath, ["--import", loader, "owner.mjs"], {
        cwd,
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      const owner = launch();
      const closed = once(owner, "close");
      const connect = async (child: typeof owner) => {
        const [options] = await once(child, "message", { signal: AbortSignal.timeout(15_000) });
        return new DaemonClient(options);
      };
      let peer: typeof owner | undefined;
      let peerClosed: Promise<unknown> | undefined;
      const waitForFile = async (name: string) => {
        const deadline = Date.now() + 10_000;
        while (!existsSync(join(cwd, name)) && Date.now() < deadline) await delay(20);
        expect(existsSync(join(cwd, name))).toBe(true);
      };
      try {
        const client = await connect(owner);
        const input = {
          cwd,
          prompt: "fixture",
          options: { fullAccess: false, fullAccessConfirmed: false },
        };
        const task = await client.startTask(input);
        await waitForFile("output");
        expect((await client.getTask(task.id)).sessionId).toBe("sess_daemon-fixture-001");
        peer = launch();
        peerClosed = once(peer, "close");
        const second = await connect(peer);
        writeFileSync(join(cwd, "retry-ready"), "");
        if (mode === "remote cancellation") {
          expect((await second.cancelTask(task.id)).state).toBe("canceled");
        } else {
          owner.kill("SIGKILL");
          await closed;
          expect((await second.getTask(task.id)).state).toBe("running");
          // Advance just this disposable record instead of waiting for its 30s lease.
          const file = join(cwd, "state", "tasks", task.id + ".json");
          const record = JSON.parse(readFileSync(file, "utf8"));
          record.owner.leaseExpiresAt = new Date(0).toISOString();
          writeFileSync(file, JSON.stringify(record));
          expect((await second.getTask(task.id)).state).toBe("orphaned");
        }
        expect((await second.resumeTask(task.id)).attempt).toBe(2);
        const independent = await second.startTask({ ...input, prompt: "independent" });
        const waitForCompletion = async (id: typeof task.id) => {
          const deadline = Date.now() + 10_000;
          let current = await second.getTask(id);
          while (["queued", "running"].includes(current.state) && Date.now() < deadline) {
            await delay(20);
            current = await second.getTask(id);
          }
          expect(current.state).toBe("completed");
        };
        await waitForFile("writer-stopping");
        await waitForCompletion(independent.id);
        const output = join(cwd, "output");
        const sizeDuringStop = statSync(output).size;
        await delay(100);
        expect(statSync(output).size).toBeGreaterThan(sizeDuringStop);
        expect((await second.getTask(task.id)).state).toBe("queued");
        expect(existsSync(join(cwd, "retry-start"))).toBe(false);
        await waitForCompletion(task.id);
        await delay(100);
        expect(readFileSync(join(cwd, "retry-start"), "utf8").trim()).toBe(
          String(statSync(output).size),
        );
        await second.shutdown();
        await peerClosed;
        if (mode === "remote cancellation") {
          await client.shutdown();
          await closed;
        }
      } finally {
        for (const child of [owner, peer]) {
          if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }
        await Promise.all([closed, peerClosed]);
        const pidFile = join(cwd, "writer.pid");
        if (existsSync(pidFile)) {
          try {
            process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
          } catch { /* already stopped */ }
        }
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}

it("stops the managed child and publishes a failed task when event storage fails", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-event-write-"));
  const root = join(cwd, "state");
  const store = new DaemonStore(root);
  store.initialize();
  const task = store.createTask({
    cwd,
    prompt: "run",
    options: { fullAccess: false, fullAccessConfirmed: false },
  });
  mkdirSync(join(root, "tasks", task.id + ".events.jsonl"));
  const entry = join(cwd, "worker.mjs");
  writeFileSync(
    entry,
    `
    import { writeFileSync } from "node:fs";
    writeFileSync("pid", String(process.pid));
    console.log("ordinary unstructured stderr/stdout noise");
    console.log(JSON.stringify({type:"progress"}));
    console.log(JSON.stringify({type:"agent_completed",payload:{result:{status:"completed"}}}));
    setInterval(()=>{},1000);
  `,
  );
  const server = new DaemonServer({
    store,
    allowedRoots: [cwd],
    tokenStore: new DaemonTokenStore(join(cwd, "token")),
    runner: createCliDaemonRunner(entry),
  });
  try {
    const address = await server.start();
    const client = new DaemonClient({
      baseUrl: `http://127.0.0.1:${address.port}`,
      token: server.getToken(),
    });
    const seen: string[] = [];
    await client.followEvents(task.id, event => {
      seen.push(event.type);
    }, { signal: AbortSignal.timeout(8000) });
    const result = await client.getTask(task.id);
    expect(result).toMatchObject({
      state: "failed",
      eventsTruncated: true,
      eventCount: 0,
      failureCode: "runner_error",
    });
    expect(result.error).toContain("regular file");
    expect(seen).toEqual(["resync_required"]);
    expect(() => process.kill(Number(readFileSync(join(cwd, "pid"), "utf8")), 0)).toThrow();
  } finally {
    await server.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});
