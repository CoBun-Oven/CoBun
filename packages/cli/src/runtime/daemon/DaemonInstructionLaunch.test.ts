import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DaemonStore, type DaemonExecutionTicket, type DaemonTaskRecord } from "@cobun-oven/daemon";
import { SessionManager, SessionStore } from "@cobun-oven/session";
import { expect, it } from "../../../../../scripts/testing/support.mjs";

const workerTimeoutMs = 30_000;
const loader = new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href;
const worker = fileURLToPath(new URL("../../test-support/DaemonLaunchWorker.ts", import.meta.url));

function start(task: DaemonTaskRecord, ticket?: DaemonExecutionTicket, stopAt = "") {
  const args = ["exec", "--jsonl", "--provider", "deepseek", "--model", "deepseek-v4-flash"];
  const sessionId = task.sessionId ?? task.options.resumeSessionId;
  if (sessionId) args.push("--resume", sessionId);
  if (task.sessionInstructionId) args.push("--resume-instruction", task.sessionInstructionId);
  else args.push("--", task.prompt);
  const child = spawn(process.execPath, ["--import", loader, worker, ...args], {
    cwd: task.cwd,
    env: {
      PATH: process.env.PATH,
      HOME: task.cwd,
      USERPROFILE: task.cwd,
      COBUN_CHILD_PROCESS: "1",
      COBUN_MANAGED_EXECUTION: JSON.stringify(ticket),
      COBUN_TEST_STOP_AT: stopAt,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    timeout: workerTimeoutMs,
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream?.setEncoding("utf8").on("data", text => {
      output += text;
    });
  return { child, exited: once(child, "exit"), output: () => output };
}

for (const boundary of [
  "reservation",
  "history",
  "journal",
  "binding",
  "conflicting edit",
  "completed elsewhere",
]) {
  it("recovers a daemon CLI launch killed at " + boundary, async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-launch-"));
    const store = new DaemonStore(join(cwd, "daemon"));
    store.initialize();
    // Also exercise an existing nonempty session selected through a prefix.
    const existing = boundary === "history" || boundary === "conflicting edit";
    const manager = new SessionManager(cwd);
    const previous = existing
      ? manager.startNewSession("deepseek", "deepseek-v4-flash")
      : undefined;
    const original = {
      id: "old",
      role: "user",
      content: [{ type: "text", text: "Previous" }],
      createdAt: new Date().toISOString(),
    };
    if (existing) manager.saveHistory([original]);
    const task = store.createTask({
      cwd,
      prompt: "Say Ready",
      options: {
        fullAccess: false,
        fullAccessConfirmed: false,
        resumeSessionId: previous?.id.slice(0, -2),
      },
    });
    let run = store.claimExecution(task.id)!;
    const point = boundary === "conflicting edit"
      ? "reservation"
      : boundary === "completed elsewhere"
      ? "journal"
      : boundary;
    const first = start(run.task, run.ticket, point);
    try {
      const [marker] = await Promise.race([once(first.child, "message"), first.exited]);
      if (marker?.boundary !== point) throw Error(first.output() || "Missing crash marker");
      first.child.kill("SIGKILL");
      await first.exited;
      expect(first.output()).not.toContain('"type":"agent_start"');
      expect(existsSync(join(cwd, "requests"))).toBe(false);
      const staged = DaemonStore.openInstructionLaunch(run.ticket, cwd);
      const sessionId = staged.sessionId!;
      if (existing) expect(sessionId).toBe(previous!.id);
      const sessionStore = new SessionStore(cwd);
      const before = sessionStore.getHistory(sessionId);
      expect(before.filter(m => m.id !== "old")).toHaveLength(point === "reservation" ? 0 : 1);
      const instructionId = staged.instructionId
        ?? staged.reserve(sessionId, "unused").instructionId;
      if (boundary === "conflicting edit") {
        manager.saveHistory([...before, { ...original, id: "another-instruction" }]);
      }
      store.cancelTask(task.id);
      expect(() => staged.confirm(sessionId, instructionId)).toThrow(/no longer owns/);
      if (boundary === "completed elsewhere") {
        const independent = start({ ...task, sessionId, sessionInstructionId: instructionId });
        const [status] = await independent.exited;
        if (status !== 0) throw Error(independent.output());
        expect(readFileSync(join(cwd, "requests"), "utf8")).toBe("1");
      }
      run.release();
      store.resumeTask(task.id);
      run = store.claimExecution(task.id)!;
      expect(() => staged.confirm(sessionId, instructionId)).toThrow(/no longer owns/);
      const retry = start(run.task, run.ticket);
      const [code] = await retry.exited;
      if (boundary === "conflicting edit") {
        expect(code).not.toBe(0);
        expect(retry.output()).toContain("session changed");
        expect(existsSync(join(cwd, "requests"))).toBe(false);
        expect(sessionStore.getHistory(sessionId).map(m => m.id)).toEqual([
          "old",
          "another-instruction",
        ]);
        return;
      }
      if (code !== 0) throw Error(retry.output());
      expect(sessionStore.listSessions()).toHaveLength(1);
      expect(
        sessionStore.getHistory(sessionId).filter(m => m.role === "user" && !m.metadata).map(m =>
          m.id
        ),
      )
        .toEqual(existing ? ["old", instructionId] : [instructionId]);
      expect(store.getTask(task.id)).toMatchObject({
        sessionId,
        sessionInstructionId: instructionId,
      });
      expect(sessionStore.getRunJournal(sessionId)).toMatchObject({
        state: "completed",
        instructionId,
      });
      expect(readFileSync(join(cwd, "requests"), "utf8")).toBe("1");
    } finally {
      if (first.child.exitCode === null && first.child.signalCode === null)
        first.child.kill("SIGKILL");
      run.release();
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 3 * workerTimeoutMs);
}
