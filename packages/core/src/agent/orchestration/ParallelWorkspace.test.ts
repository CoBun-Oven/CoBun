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

for (const missing of [true, false])
  test(
    "a settled failed writer preserves a later verified sibling across restart and rejects changed input, missing delivery="
      + missing,
    { timeout: 60000 },
    async t => {
      const { AgentRunTracker } = await import("./AgentRunTracker.js");
      const { StageContinuation } = await import("./StageContinuation.js");
      const cwd = mkdtempSync(join(tmpdir(), "cobun-partial-"));
      t.after(() => rmSync(cwd, { force: true, recursive: true }));
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
      git("init", "-q");
      git("config", "user.email", "test@example.invalid");
      git("config", "user.name", "Test");
      writeFileSync(join(cwd, ".gitignore"), ".cobun/\n");
      git("add", "-A");
      git("commit", "--no-verify", "--no-gpg-sign", "-qm", "base");
      const seen: string[] = [];
      const input = {
        summary: "Parallel",
        tasks: ["a", "b"].map(id => ({ id, task: id, scopes: [id] })),
      };
      async function execute(resumeRunId?: string) {
        const manager = new WorktreeManager(cwd);
        const tracker = new AgentRunTracker(cwd, "two", 10, () => {}, () => {});
        const continuation = new StageContinuation(
          cwd,
          tracker,
          manager,
          new AbortController().signal,
          {},
          resumeRunId ? { resumeRunId } : { mission: "inspect", preview: true },
        );
        try {
          const restored = await continuation.prepare(true);
          if (!restored) tracker.initialize(undefined, undefined, "inspect");
          tracker.recordUsage(tracker.ledger.snapshot());
          const result = await prepareParallelWorkspace(
            {
              batches: new AgentBatch(),
              maxConcurrency: 2,
              timeoutMs: 15000,
              report: () => {},
              failedOutcome: (_, message) => {
                throw Error(message);
              },
              abortedOutcome: (attempts, message) => ({
                status: "aborted",
                sessionId: "test",
                attempts,
                reason: "interrupted",
                message,
              }),
              write: async (path, _plan, { id }) => {
                seen.push(id);
                writeFileSync(join(path, id), id);
                const snapshot = await new VerificationWorkspace().capture(path, [id]);
                assert.ok("digest" in snapshot);
                const shared = {
                  sessionId: id,
                  attempts: 1,
                  receipt: {
                    workspaceDigest: snapshot.digest,
                    verification: "passed" as const,
                    modifiedFiles: [id],
                    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
                    cost: { known: true, usd: 0 },
                  },
                };
                if (id === "a" && !restored)
                  return {
                    ...shared,
                    status: "failed",
                    error: { code: "execution_error", message: "failed" },
                    receipt: {
                      ...shared.receipt,
                      verification: "failed",
                      ...(missing ? { delivery: { confirmed: [], outstanding: ["a"] } } : {}),
                    },
                  };
                return { ...shared, status: "completed" };
              },
            },
            manager,
            restored ?? input,
            continuation,
          );
          const id = tracker.id;
          if (!result.success) {
            assert.ok(result.preserved);
            assert.equal(result.outcome.status, restored ? "aborted" : "failed");
            if (restored) assert.equal(continuation.options.preview, true);
            tracker.finish(result.outcome);
            assert.ok(!existsSync(join(cwd, "b")));
          } else {
            assert.deepEqual(manager.listChangedFiles(result.integration), ["a", "b"]);
            manager.discardWorktree(result.integration);
          }
          return id;
        } finally {
          tracker.dispose();
        }
      }
      const id = await execute();
      writeFileSync(join(cwd, "drift"), "changed");
      await assert.rejects(execute(id), /changed/);
      rmSync(join(cwd, "drift"));
      await execute(id);
      assert.ok(!existsSync(join(cwd, "a")));
      assert.notEqual(git("branch", "--list", "cobun-wt-*"), "");
      await execute(id);
      assert.deepEqual(seen, ["a", "b", "a"]);
      assert.equal(git("branch", "--list", "cobun-wt-*"), "");
    },
  );
