import { once } from "node:events";
import { it, expect } from "../../../scripts/testing/support.mjs";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { spawnTaskProcess, runForegroundProcess } from "./ownedProcess.js";

it("forwards worker input, output, scoped environment and exit status through its host", async () => {
  const child = spawnTaskProcess(process.execPath, [
    "-e",
    `
    process.stdin.on("data", chunk => process.stdout.write(process.env.FIXTURE_PREFIX + chunk));
    process.stdin.on("end", () => process.exitCode = 7);
  `,
  ], { cwd: process.cwd(), env: { FIXTURE_PREFIX: "ok-" } });
  let output = "";
  child.stdout.on("data", chunk => {
    output += chunk;
  });
  const closed = once(child, "close");
  child.stdin.end("input");
  expect((await closed)[0]).toBe(7);
  expect(output).toBe("ok-input");
});

for (const boundary of ["normal exit", "output limit", "owner exit"]) {
  it("releases descendant resources on " + boundary, async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-process-close-"));
    let owner: ChildProcess | undefined;
    let exited: Promise<unknown> | undefined;
    try {
      writeFileSync(
        join(cwd, "child.cjs"),
        `
        const fs = require("node:fs");
        const db = new (require("node:sqlite").DatabaseSync)("held.db");
        process.on("SIGTERM", () => {});
        db.exec("BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS held(id)");
        fs.writeFileSync("ready", "");
        setTimeout(() => process.exit(), 12000);
      `,
      );
      writeFileSync(
        join(cwd, "root.cjs"),
        `
        const fs = require("node:fs");
        require("node:child_process").spawn(process.execPath, ["child.cjs"], {stdio:"ignore"});
        const timer = setInterval(() => {
          if (!fs.existsSync("ready")) return;
          clearInterval(timer);
          if (process.argv[2] === "normal exit") process.exit(7);
          if (process.argv[2] === "output limit") process.stdout.write("x".repeat(4096));
        }, 10);
      `,
      );
      const args = ["root.cjs", boundary];
      const options = { cwd, env: process.env, timeoutMs: 8000, maxOutputBytes: 1024 };
      if (boundary === "owner exit") {
        const module = new URL("./ownedProcess.ts", import.meta.url).href;
        const ownerFile = join(cwd, "owner.mjs");
        writeFileSync(
          ownerFile,
          `
          import {runForegroundProcess} from ${JSON.stringify(module)};
          await runForegroundProcess(process.execPath, ["root.cjs","owner exit"], {
            cwd:process.cwd(),env:process.env,timeoutMs:8000,maxOutputBytes:1024
          });
        `,
        );
        owner = spawn(process.execPath, [
          "--import",
          new URL("../../../scripts/testing/register.mjs", import.meta.url).href,
          ownerFile,
        ], { cwd, stdio: "ignore" });
        exited = once(owner, "exit");
        const until = Date.now() + 7000;
        while (!existsSync(join(cwd, "ready")) && Date.now() < until) await delay(20);
        expect(existsSync(join(cwd, "ready"))).toBe(true);
        owner.kill("SIGKILL");
        await exited;
      } else {
        const result = await runForegroundProcess(process.execPath, args, options);
        if (boundary === "normal exit") expect(result.exitCode).toBe(7);
        else {
          expect(result.isMaxBuffer).toBe(true);
          expect(result.stdout).toHaveLength(1024);
        }
      }
      expect(existsSync(join(cwd, "ready"))).toBe(true);
      const db = new DatabaseSync(join(cwd, "held.db"));
      try {
        // A surviving supervisor cleans up asynchronously when its owner is killed.
        // Normal command returns must already have released the descendant's lock.
        if (boundary === "owner exit") db.exec("PRAGMA busy_timeout=3500");
        db.exec("BEGIN EXCLUSIVE; ROLLBACK");
      } finally {
        db.close();
      }
    } finally {
      owner?.kill("SIGKILL");
      await exited;
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
