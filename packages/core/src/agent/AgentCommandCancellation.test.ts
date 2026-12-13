import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { applyPermissionModePreset, DEFAULT_CONFIG } from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { SessionStore } from "@cobun-oven/session";
import { AgentLoop } from "./AgentLoop.js";
import { expect, it } from "../../../../scripts/testing/support.mjs";

for (const mode of ["abort", "timeout", "guardian loss"]) {
  it.skipIf(mode === "guardian loss" && (process.platform === "win32" || !existsSync("/bin/ps")))(
    "reaps the foreground process tree and records Git-visible effects on " + mode,
    async () => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-command-audit-"));
      const config = structuredClone(DEFAULT_CONFIG);
      applyPermissionModePreset(config, "auto");
      config.tools.mcp.enabled = false;
      config.tools.bash.enabled = true;
      config.tools.bash.timeoutMs = mode === "timeout" ? 2000 : 10000;
      const tool = mode === "timeout" ? "run_tests" : "bash";
      const args = { command: "node parent.cjs" };
      const interaction = { askApproval: async () => true, showText() {}, showDiff() {} };
      let loop: AgentLoop | undefined;
      let running: ReturnType<AgentLoop["run"]> | undefined;
      try {
        execFileSync("git", ["init", "-q"], { cwd });
        writeFileSync(join(cwd, ".gitignore"), ".cobun/\nlock.db*\n");
        writeFileSync(
          join(cwd, "child.cjs"),
          `
        const fs = require("node:fs");
        process.on("SIGTERM", () => {});
        const lock = new (require("node:sqlite").DatabaseSync)("lock.db");
        lock.exec("BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS held(id INTEGER)");
        fs.appendFileSync("changed.txt", "x");
        setTimeout(() => { fs.writeFileSync("late.txt", "too late"); }, 3500);
        setTimeout(() => process.exit(2), 6000);
      `,
        );
        writeFileSync(
          join(cwd, "parent.cjs"),
          `
        console.log("command started");
        require("node:child_process").spawn(process.execPath, ["child.cjs"], {stdio: "ignore"});
      `,
        );
        let requests = 0;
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
            if (requests <= 2) {
              yield {
                type: "tool_call",
                toolCall: { id: "call-" + requests, name: tool, arguments: JSON.stringify(args) },
              };
            } else if (requests === 3) {
              expect(JSON.stringify(input.messages)).toContain("final result is unresolved");
              yield {
                type: "tool_call",
                toolCall: {
                  id: "verify",
                  name: "run_tests",
                  arguments: '{"command":"node --check parent.cjs"}',
                },
              };
            } else yield { type: "text_delta", text: "Finished" };
            yield { type: "done" };
          },
        };
        loop = AgentLoop.initialize(cwd, config, provider, "Run the fixture once.", interaction, {
          nonInteractive: true,
          disableMcp: true,
        });
        const id = loop.getSessionId();
        running = loop.run();
        const marker = join(cwd, "changed.txt");
        const until = Date.now() + 10000;
        while (!existsSync(marker) && Date.now() < until) await delay(20);
        expect(existsSync(marker)).toBe(true);
        if (mode === "abort") loop.abort("immediate");
        if (mode === "guardian loss") {
          const dir = join(cwd, ".cobun", "command-owners");
          const guard = readdirSync(dir).find(f => /^cmd_[a-f0-9]{32}\.sqlite$/.test(f));
          const receipt = new DatabaseSync(join(dir, guard!), { readOnly: true });
          try {
            const host = receipt.prepare("SELECT groupId FROM command").get()?.groupId;
            expect(typeof host).toBe("number");
            const guardian = execFileSync("/bin/ps", ["-p", String(host), "-o", "ppid="], {
              encoding: "utf8",
            }).trim();
            expect(guardian).toMatch(/^\d+$/);
            const identity = execFileSync("/bin/ps", ["-p", guardian, "-o", "command="], {
              encoding: "utf8",
            });
            expect(identity).toContain("commandGuardian.mjs");
            process.kill(Number(guardian), "SIGKILL");
          } finally {
            receipt.close();
          }
        }
        const outcome = await running;
        expect(outcome.status).toBe(mode === "abort" ? "aborted" : "completed");
        expect(outcome.receipt?.modifiedFiles).toEqual(["changed.txt"]);
        const store = new SessionStore(cwd);
        const trace = store.exportTrace(id);
        const record = trace.toolCalls.find(r => r.id === "call-1");
        expect(record?.status).toBe("failed");
        expect(JSON.parse(record?.outputJson ?? "{}")).toMatchObject({
          failure: {
            code: mode === "abort"
              ? "cancelled"
              : mode === "guardian loss"
              ? "outcome_unknown"
              : "timeout",
            details: { executionSettled: mode !== "guardian loss" },
          },
          data: { stdout: "command started", exitCode: null },
        });
        expect(
          store.getHistory(id).flatMap(m => m.content).some(b =>
            b.type === "tool_result" && b.toolResult.toolCallId === "call-1"
            && b.toolResult.recovery === "execution_unknown"
          ),
        ).toBe(true);
        const lock = new DatabaseSync(join(cwd, "lock.db"));
        try {
          lock.exec("BEGIN EXCLUSIVE; ROLLBACK");
        } finally {
          lock.close();
        }
        // A user cancellation is terminal. A timed-out call may be followed by
        // another model turn, which must not repeat the same unresolved effect.
        expect(requests).toBe(mode === "abort" ? 1 : 4);
        expect(readFileSync(marker, "utf8")).toBe("x");
        expect(existsSync(join(cwd, "late.txt"))).toBe(false);
      } finally {
        loop?.abort("immediate");
        await running?.catch(() => {});
        await loop?.dispose();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
