import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { VerificationWorkspace } from "../../verification/VerificationWorkspace.js";
import { AgentBatch } from "./AgentBatch.js";
import { prepareParallelWorkspace } from "./ParallelWorkspace.js";
import type { ParallelWorkPlan } from "./ParallelWorkPlan.js";

const plan: ParallelWorkPlan = {
  summary: "Migrate both clients and check their output",
  tasks: [
    { id: "check", task: "check", scopes: ["report"], dependsOn: ["legacy", "modern"] },
    { id: "legacy", task: "adapt", scopes: ["legacy"], dependsOn: ["api"] },
    { id: "api", task: "define", scopes: ["api"] },
    { id: "modern", task: "adapt", scopes: ["modern"], dependsOn: ["api"] },
  ],
};

for (const failure of [
  "none",
  "unverified",
  "scope",
  "empty",
  "setup",
  "untracked",
  "repair",
  "unsettled",
  "stale",
  "outstanding",
  "cancel",
  "repeat",
]) {
  test("staged writer handoff preserves the caller and enforces prerequisites: " + failure, {
    timeout: 60000,
  }, async t => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-stages-"));
    t.after(() => rmSync(cwd, { force: true, recursive: true, maxRetries: 5 }));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
        .trim();
    git("init", "-q");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(cwd, ".gitignore"), ".cobun/\n");
    writeFileSync(join(cwd, "user"), "original");
    git("add", "-A");
    git("commit", "--no-verify", "--no-gpg-sign", "-qm", "initial");
    writeFileSync(join(cwd, "user"), "staged");
    git("add", "user");
    writeFileSync(join(cwd, "user"), "working");
    const initial = git("status", "--porcelain");
    class Manager extends WorktreeManager {
      override createWorktree(...args: Parameters<WorktreeManager["createWorktree"]>) {
        if (failure === "setup" && args[0].startsWith("legacy-")) throw Error("failed stage setup");
        return super.createWorktree(...args);
      }
    }
    const manager = new Manager(cwd);
    const seen: string[] = [];
    const batches = new AgentBatch();
    const result = await prepareParallelWorkspace(
      {
        batches,
        repairBudgetUsd: 1,
        maxConcurrency: 2,
        timeoutMs: 15000,
        report: () => {},
        failedOutcome: (attempts, message) => ({
          status: "failed",
          sessionId: "test",
          attempts,
          error: { code: "execution_error", message },
        }),
        abortedOutcome: (attempts, message) => ({
          status: "aborted",
          sessionId: "test",
          attempts,
          reason: "interrupted",
          message,
        }),
        write: async (path, _, task, _signal, repair) => {
          seen.push(task.id);
          const read = (name: string) => readFileSync(join(path, name), "utf8");
          assert.equal(read("user"), "working");
          for (const id of task.dependsOn ?? []) assert.equal(read(id), id);
          if (task.id === "modern") assert.ok(!existsSync(join(path, "legacy")));
          if (task.id === "api") writeFileSync(join(cwd, "user"), "concurrent");
          const file = failure === "scope" ? "user" : task.scopes[0];
          const broken = ["repair", "repeat", "unsettled"].includes(failure) && task.id === "legacy"
            && (!repair || failure === "repeat");
          if (repair) {
            assert.equal(task.id, "legacy");
            assert.equal(read("legacy"), "wrong");
            assert.match(repair.feedback, /invalid export/);
            assert.ok(repair.remainingUsd > 0 && repair.remainingUsd <= 0.75);
          }
          if (failure !== "empty") writeFileSync(join(path, file), broken ? "wrong" : task.id);
          if (broken)
            return {
              status: "failed",
              attempts: 1,
              sessionId: task.id,
              error: { code: "verification_failed", message: "invalid export" },
              receipt: {
                modifiedFiles: [file],
                verification: "failed",
                usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
                cost: {
                  known: failure !== "unsettled",
                  usd: failure === "unsettled" ? null : 0.25,
                },
              },
            };
          const snapshot = await new VerificationWorkspace().capture(path, [file]);
          assert.ok("digest" in snapshot);
          if (failure === "stale") writeFileSync(join(path, file), "later");
          if (failure === "cancel") batches.abort();
          return {
            status: "completed",
            attempts: 1,
            sessionId: task.id,
            receipt: {
              workspaceDigest: snapshot.digest,
              ...(failure === "outstanding"
                ? { delivery: { confirmed: [], outstanding: ["missing"] } }
                : {}),
              modifiedFiles: failure === "untracked" ? [] : [file],
              verification: failure === "unverified" ? "not_run" : "passed",
              usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
              cost: { known: true, usd: 0 },
            },
          };
        },
      },
      manager,
      plan,
    );
    assert.equal(git("status", "--porcelain"), initial);
    assert.equal(git("show", ":user"), "staged");
    assert.equal(readFileSync(join(cwd, "user"), "utf8"), "concurrent");
    if (failure === "none" || failure === "repair") {
      assert.ok(result.success, JSON.stringify(result));
      assert.deepEqual(seen, [
        "api",
        "legacy",
        "modern",
        ...(failure === "repair" ? ["legacy"] : []),
        "check",
      ]);
      assert.deepEqual(manager.listChangedFiles(result.integration), [
        "api",
        "legacy",
        "modern",
        "report",
      ]);
      assert.ok(manager.mergeAndCleanup(result.integration).success);
      assert.equal(readFileSync(join(cwd, "report"), "utf8"), "check");
      assert.equal(readFileSync(join(cwd, "user"), "utf8"), "concurrent");
      assert.equal(git("show", ":user"), "staged");
    } else {
      assert.ok(!result.success);
      assert.deepEqual(seen, [
        "api",
        ...(["unsettled", "repeat"].includes(failure) ? ["legacy", "modern"] : []),
        ...(failure === "repeat" ? ["legacy"] : []),
      ]);
      assert.ok(!existsSync(join(cwd, "api")));
    }
    assert.equal(git("branch", "--list", "cobun-wt-*"), "");
  });
}
