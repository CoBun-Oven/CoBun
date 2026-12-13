import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DaemonAuditLog, DaemonServer, DaemonStore, DaemonTokenStore } from "@cobun-oven/daemon";
import { it, mockTools } from "../../../../scripts/testing/support.mjs";
import { LocalDaemonState } from "../runtime/daemon/LocalDaemonState.js";
import { runDaemonCommand } from "./daemon.js";

it("uses the same typed task and error responses for local discovery and an explicit host", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-daemon-cli-"));
  const local = new LocalDaemonState(join(cwd, ".cobun", "daemon"));
  const store = new DaemonStore(local.directory);
  const server = new DaemonServer({
    store,
    allowedRoots: [cwd],
    runner: {
      async run() {
        throw Error("A terminal task was dispatched");
      },
    },
    tokenStore: new DaemonTokenStore(local.tokenPath),
    auditLog: new DaemonAuditLog("audit.jsonl", cwd),
  });
  const lines: string[] = [];
  const log = mockTools.spyOn(console, "log").mockImplementation(value => {
    lines.push(String(value));
  });
  try {
    const address = await server.start();
    const metadata = {
      ...address,
      schemaVersion: 1 as const,
      protocolVersion: 1 as const,
      roots: [cwd],
      tokenPath: local.tokenPath,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    };
    local.write(metadata);
    const task = store.createTask({
      cwd,
      prompt: "check",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    store.cancelTask(task.id);
    const options = { cwd, json: true, taskId: task.id };
    mockTools.stubEnv("COBUN_DAEMON_TOKEN", server.getToken());
    const remote = { ...options, remoteUrl: "http://127.0.0.1:" + address.port };
    for (const command of ["tasks", "inspect"] as const) {
      assert.equal(await runDaemonCommand(command, options), 0);
      assert.equal(await runDaemonCommand(command, remote), 0);
      assert.deepEqual(JSON.parse(lines.pop()!), JSON.parse(lines.pop()!));
    }
    assert.equal(await runDaemonCommand("status", options), 0);
    assert.equal(JSON.parse(lines.pop()!).diagnostics.runnerStarts, 0);
    assert.equal(await runDaemonCommand("audit", options), 0);
    assert.equal(JSON.parse(lines.pop()!).verification.valid, true);
    assert.equal(await runDaemonCommand("remove", options), 0);
    assert.equal(JSON.parse(lines.pop()!).removed.id, task.id);
    for (const host of [options, remote]) {
      assert.equal(await runDaemonCommand("inspect", host), 1);
      assert.equal(JSON.parse(lines.pop()!).error.code, "not_found");
    }
    await assert.rejects(
      runDaemonCommand("remove", { ...options, taskId: "invalid" }),
      /Invalid daemon task id/,
    );
    const clear = server.waitForStop().then(() => local.clear(metadata));
    assert.equal(await runDaemonCommand("stop", options), 0);
    await clear;
    assert.equal(JSON.parse(lines.pop()!).state, "stopped");
  } finally {
    mockTools.unstubAllEnvs();
    log.mockRestore();
    await server.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});
