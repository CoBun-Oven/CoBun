import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, readFileSync, statSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient, type DaemonTaskRecord } from "@cobun-oven/daemon";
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

for (const mode of ["cancel", "owner-exit"]) {
  it.skipIf(process.platform === "win32")("stops descendant writes after " + mode, async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-descendant-"));
    const runner = new URL("./DaemonTaskRunner.ts", import.meta.url).href;
    const loader = new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href;
    const launcher = new URL("../../../../shared/src/ownedProcess.ts", import.meta.url).href;
    writeFileSync(
      join(cwd, "writer.mjs"),
      `
      import { writeFileSync, appendFileSync } from "node:fs";
      process.on("SIGTERM", () => {});
      writeFileSync("writer.pid", String(process.pid));
      setInterval(() => appendFileSync("output", "."), 20);
    `,
    );
    writeFileSync(
      join(cwd, "task.mjs"),
      `
      import ${JSON.stringify(loader)};
      const fs = await import("node:fs");
      if (fs.existsSync("retry-ready")) {
        console.log(JSON.stringify({type:"agent_completed",payload:{result:{status:"completed"}}}));
        process.exit(0);
      }
      const {spawnTaskProcess} = await import(${JSON.stringify(launcher)});
      spawnTaskProcess(process.execPath, ["writer.mjs"], {cwd:process.cwd(),env:{}});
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
        runner:createCliDaemonRunner("./task.mjs"), allowedRoots:[process.cwd()],port:0,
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
    let owner = launch();
    const clientFor = async () => {
      const [options] = await once(owner, "message", { signal: AbortSignal.timeout(8000) });
      return new DaemonClient(options);
    };
    let closed = once(owner, "close");
    try {
      let client = await clientFor();
      const task = await client.startTask({
        cwd,
        prompt: "fixture",
        options: { fullAccess: false, fullAccessConfirmed: false },
      });
      const output = join(cwd, "output");
      const deadline = Date.now() + 10_000;
      while (!existsSync(output) && Date.now() < deadline && owner.exitCode === null)
        await delay(20);
      expect(existsSync(output)).toBe(true);
      if (mode === "cancel") {
        expect((await client.cancelTask(task.id)).state).toBe("canceled");
      } else {
        owner.kill("SIGKILL");
        await closed;
      }
      await delay(500);
      const size = statSync(output).size;
      await delay(150);
      expect(statSync(output).size).toBe(size);
      if (mode === "owner-exit") {
        owner = launch();
        closed = once(owner, "close");
        client = await clientFor();
        expect((await client.getTask(task.id)).state).toBe("running");
        // Advance just this disposable record's lease instead of waiting for a real 30s expiry.
        const file = join(cwd, "state", "tasks", task.id + ".json");
        const record = JSON.parse(readFileSync(file, "utf8"));
        record.owner.leaseExpiresAt = new Date(0).toISOString();
        writeFileSync(file, JSON.stringify(record));
        expect((await client.getTask(task.id)).state).toBe("orphaned");
        writeFileSync(join(cwd, "retry-ready"), "");
        expect((await client.resumeTask(task.id)).attempt).toBe(2);
        const deadline = Date.now() + 5_000;
        let current = await client.getTask(task.id);
        while (["queued", "running"].includes(current.state) && Date.now() < deadline) {
          await delay(20);
          current = await client.getTask(task.id);
        }
        expect(current.state).toBe("completed");
      }
      await client.shutdown();
      await closed;
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill("SIGKILL");
      const pidFile = join(cwd, "writer.pid");
      if (existsSync(pidFile)) {
        try {
          process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
        } catch { /* already stopped */ }
      }
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
