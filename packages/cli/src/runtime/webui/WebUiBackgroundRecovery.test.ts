import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { z } from "zod";
import { applyPermissionModePreset, DEFAULT_CONFIG } from "@cobun-oven/config";
import { AgentLoop } from "@cobun-oven/core";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { startCoBunWebUi, stopCoBunWebUi } from "./WebUiServer.js";
import { expect, it } from "../../../../../scripts/testing/support.mjs";

it("recovers an orphaned launch on HTTP reconnect and blocks replay under a new model call ID", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-background-reconnect-"));
  writeFileSync(
    join(cwd, "work.cjs"),
    `process.on("SIGTERM", () => {});
    const db = new (require("node:sqlite").DatabaseSync)("held.db");
    db.exec("BEGIN EXCLUSIVE");
    require("node:fs").appendFileSync("executed", "x");
    setTimeout(() => {}, 30000);`,
  );
  const child = spawn(process.execPath, [
    "--import",
    new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href,
    fileURLToPath(
      new URL("../../../../core/src/test-support/AgentBackgroundCrashWorker.ts", import.meta.url),
    ),
    cwd,
  ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  let loop: AgentLoop | undefined;
  try {
    const [value] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(12000) }),
      exited,
    ]);
    const marker = z.object({
      sessionId: z.string(),
      instructionId: z.string(),
      taskId: z.string(),
    }).parse(value);
    const probeWrite = () => {
      const db = new DatabaseSync(join(cwd, "held.db"));
      try {
        db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE; CREATE TABLE next_run(id); COMMIT");
      } finally {
        db.close();
      }
    };
    assert.throws(probeWrite, { errcode: 5 });
    child.kill("SIGKILL");
    await exited;
    let requests = 0;
    const config = structuredClone(DEFAULT_CONFIG);
    applyPermissionModePreset(config, "auto");
    config.tools.bash.enabled = true;
    const provider: ModelProvider = {
      id: "fixture",
      type: "openai-compatible",
      capabilities: {
        streaming: true,
        toolCalls: true,
        jsonMode: false,
        thinking: false,
        vision: false,
        promptCaching: false,
      },
      async *chat(input) {
        requests++;
        if (requests === 1) {
          probeWrite();
          expect(JSON.stringify(input.messages)).toContain("outcome_unknown");
          yield {
            type: "tool_call",
            toolCall: {
              id: "reissued",
              name: "bash",
              arguments: '{"background":false,"timeoutMs":1500,"command":"node work.cjs"}',
            },
          };
        } else if (requests === 2) {
          expect(JSON.stringify(input.messages)).toContain("final result is unresolved");
          yield {
            type: "tool_call",
            toolCall: {
              id: "inspect",
              name: "get_background_task_output",
              arguments: JSON.stringify({ taskIds: [marker.taskId] }),
            },
          };
        } else {
          expect(JSON.stringify(input.messages)).toContain("outputUnavailable");
          yield { type: "text_delta", text: "The background result is unknown." };
        }
        yield { type: "done" };
      },
    };
    loop = AgentLoop.initialize(
      cwd,
      config,
      provider,
      "",
      { askApproval: async () => true, showText() {}, showDiff() {} },
      {
        sessionId: marker.sessionId,
        requireSession: true,
        continueSavedTask: true,
        resumeInstructionId: marker.instructionId,
        nonInteractive: true,
        disableMcp: true,
      },
    );
    const handle = await startCoBunWebUi({ cwd, config, loop, port: 0, open: false });
    const url = new URL(handle.url);
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    const response = await fetch(url.origin + "/api/status", {
      headers: { Authorization: "Bearer " + token },
    });
    expect(response.status).toBe(200);
    const status = await response.json();
    expect(status.backgroundTasks).toMatchObject([{
      id: marker.taskId,
      status: "outcome_unknown",
      exitCode: null,
    }]);
    expect(status.backgroundTasks[0]).not.toHaveProperty("command");
    expect((await loop.run()).status).toBe("completed");
    expect(requests).toBe(3);
    expect(readFileSync(join(cwd, "executed"), "utf8")).toBe("x");
  } finally {
    child.kill("SIGKILL");
    await exited;
    await stopCoBunWebUi();
    await loop?.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("waits locally across polling intervals and confirms a stopped process tree on reconnect", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-http-stop-"));
  const config = structuredClone(DEFAULT_CONFIG);
  applyPermissionModePreset(config, "auto");
  config.tools.bash.enabled = true;
  config.tools.backgroundTasks.completionWaitMs = 1000;
  config.tools.backgroundTasks.terminateGraceMs = 150;
  writeFileSync(
    join(cwd, "hold.cjs"),
    `
    if (process.argv[2] === "child") {
      process.on("SIGTERM", () => {});
      const db = new (require("node:sqlite").DatabaseSync)("work.db");
      db.exec("BEGIN EXCLUSIVE");
      require("node:fs").writeFileSync("ready", "yes");
    } else {
      require("node:child_process").spawn(process.execPath, [__filename, "child"], { stdio: "ignore" });
    }
    setTimeout(() => {}, 30000);
  `,
  );
  let requests = 0, waiting!: () => void;
  const entered = new Promise<void>(resolve => {
    waiting = resolve;
  });
  const provider: ModelProvider = {
    id: "fixture",
    type: "openai-compatible",
    capabilities: {
      streaming: true,
      toolCalls: true,
      jsonMode: false,
      thinking: false,
      vision: false,
      promptCaching: false,
    },
    async *chat() {
      if (++requests === 1)
        yield {
          type: "tool_call",
          toolCall: {
            id: "launch",
            name: "bash",
            arguments: '{"background":true,"command":"node hold.cjs"}',
          },
        };
      else yield { type: "text_delta", text: "Check the job." };
      yield { type: "done" };
    },
  };
  const loop = AgentLoop.initialize(
    cwd,
    config,
    provider,
    "Run the local test job.",
    {
      askApproval: async () => true,
      showDiff() {},
      showText(text) {
        if (text.includes("before finalizing")) waiting();
      },
    },
    { nonInteractive: true, disableMcp: true },
  );
  const deadline = AbortSignal.timeout(15000);
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config,
      loop,
      port: 0,
      open: false,
      async startTask() {
        const result = await loop.run();
        return { ok: result.status === "completed", status: result.status };
      },
      cancelPrompt() {
        loop.abort("immediate");
        return { ok: true };
      },
    });
    const url = new URL(handle.url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "Content-Type": "application/json",
    };
    const sessionId = loop.getSessionId(), turnId = "web-stop-owned-task";
    const api = (route: string, body?: object) =>
      fetch(url.origin + route, {
        headers,
        signal: deadline,
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      });
    expect((await api("/api/task", { turnId, sessionId, action: "plan" })).status).toBe(202);
    await Promise.race([
      entered,
      once(deadline, "abort").then(() => {
        throw Error("Wait did not start");
      }),
    ]);
    while (!existsSync(join(cwd, "ready"))) {
      deadline.throwIfAborted();
      await delay(10);
    }
    await delay(2200);
    const before = await (await api("/api/status")).json();
    expect(before.backgroundTasks).toMatchObject([{ status: "running" }]);
    const probe = () => {
      const db = new DatabaseSync(join(cwd, "work.db"));
      try {
        db.exec("BEGIN EXCLUSIVE; ROLLBACK");
      } finally {
        db.close();
      }
    };
    assert.throws(probe, { errcode: 5 });
    expect((await api("/api/cancel", { turnId, sessionId })).ok).toBe(true);
    let receipt;
    do {
      receipt = await (await api("/api/turn?turnId=" + turnId)).json();
      if (receipt.status === "running") await delay(20);
    } while (receipt.status === "running");
    expect(receipt.status).toBe("aborted");
    const after = await (await api("/api/status")).json();
    expect(after.backgroundTasks).toMatchObject([{
      id: before.backgroundTasks[0].id,
      status: "killed",
    }]);
    probe();
    expect(requests).toBe(2);
  } finally {
    loop.abort("immediate");
    await stopCoBunWebUi();
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});
