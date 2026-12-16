import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { AgentRunStore, agentRunRevision } from "@cobun-oven/session";
import { runProgress } from "./attach.js";
import { reviewedMissionGoal } from "./runs.js";
import { VerificationWorkspace } from "@cobun-oven/core";
import { ConfigSchema } from "@cobun-oven/config";
import { workbenchRequest } from "../runtime/webui/WorkbenchFiles.js";
import { previewDocument } from "./preview.js";

it("uses a pinned net diff, disables scripts, rejects drift and keeps handoff scoped", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-preview-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init");
    git("config", "user.name", "test");
    git("config", "user.email", "test@example.com");
    writeFileSync(join(root, "page.html"), "<p>Original</p>");
    writeFileSync(join(root, ".gitignore"), ".cobun/\n");
    git("add", ".");
    git("commit", "-m", "original");
    const manager = new WorktreeManager(root);
    const session = manager.createWorktree("integration_preview", { snapshotWorkingTree: true });
    const page = join(session.path, "page.html");
    writeFileSync(page, "intermediate-only");
    manager.checkpointIntegration(session);
    const content = "<details open>Final</details><script>throw Error('untrusted')</script>";
    writeFileSync(page, content);
    writeFileSync(join(session.path, "other.txt"), "File two\n");
    writeFileSync(join(session.path, "binary.dat"), Buffer.from([0, 3, 9]));
    manager.checkpointIntegration(session);
    const workspace = manager.identifyWorkspace(session.path);
    assert.notEqual(workspace, "main");
    if (workspace === "main" || !session.baseCommit || !session.destinationRef) assert.fail();
    const handoff = {
      workspace,
      baseCommit: session.baseCommit,
      baselineCommit: session.baselineCommit,
      destinationRef: session.destinationRef,
      plan: "{}",
      digest: "a".repeat(64),
      completedStages: 1,
    };
    const result = manager.previewIntegration(handoff, "page.html");
    const fork = manager.forkSelection(handoff, ["page.html"]);
    try {
      assert.deepEqual(manager.listChangedFiles(fork), ["page.html"]);
      assert.equal(readFileSync(join(fork.path, "page.html"), "utf8"), content);
      assert.equal(readFileSync(join(root, "page.html"), "utf8"), "<p>Original</p>");
      assert.deepEqual(manager.previewIntegration(handoff).changes, result.changes);
    } finally {
      manager.discardWorktree(fork);
    }
    for (const invalid of [
      [],
      ["../page.html"],
      ["binary.dat"],
      ["page.html", "page.html"],
      ["page.html", "other.txt"],
    ])
      assert.throws(() => manager.forkSelection(handoff, invalid), /readable files/);
    assert.equal(result.html, content);
    assert.equal(result.changes.length, 3);
    assert.equal(result.changes.find(change => change.file === "binary.dat")?.patch, null);
    const patch = result.changes.find(change => change.file === "page.html")?.patch;
    assert.ok(patch?.includes("Final") && !patch.includes("intermediate-only"));
    assert.ok(patch);
    const selection = ".cobun/chosen.patch";
    const save = (bytes: string) => writeFileSync(join(root, selection), bytes);
    const check = () => manager.checkPreviewPatch(handoff, selection);
    save(patch);
    const before = git("diff", "--cached");
    assert.deepEqual(check().files, ["page.html"]);
    assert.deepEqual(git("diff", "--cached"), before);
    writeFileSync(join(root, "page.html"), "My later edit");
    assert.throws(check, /local edits/);
    assert.equal(readFileSync(join(root, "page.html"), "utf8"), "My later edit");
    writeFileSync(join(root, "page.html"), "<p>Original</p>");
    for (const invalid of [patch + patch, patch.replace("Final", "Other"), patch + "extra"]) {
      save(invalid);
      assert.throws(check, /differs from this stage/);
    }
    assert.throws(() => manager.checkPreviewPatch(handoff, "../chosen.patch"));
    save(result.changes.map(c => c.patch ?? "").join(""));
    assert.deepEqual(check().files, ["other.txt", "page.html"]);
    const html = previewDocument(result, 1);
    assert.ok(html.includes('sandbox=""') && !html.includes("<script>throw"));
    assert.ok(!html.includes("intermediate-only"));
    assert.throws(() => manager.previewIntegration(handoff, "../page.html"));
    assert.throws(() => manager.previewIntegration(handoff, "other.txt"));
    assert.equal(readFileSync(join(root, "page.html"), "utf8"), "<p>Original</p>");
    const store = new AgentRunStore(root);
    store.initialize();
    for (
      const source of [undefined, { sessionId: "sess_friendly-panda-456", turnId: "request_2" }]
    ) {
      const run = store.createRun({
        mission: "trial",
        source,
        task: "original goal",
        budgetUsd: 5,
      });
      store.recordUsage(run.id, {
        totalInputTokens: 42,
        totalOutputTokens: 3,
        totalCostEstimate: 0.1,
        costEstimateKnown: true,
      });
      const snapshot = await new VerificationWorkspace().capture(root, []);
      if ("error" in snapshot) assert.fail(snapshot.error);
      store.setHandoff(
        run.id,
        source ? { ...handoff, preview: true, workspaceDigest: snapshot.digest } : handoff,
      );
      const paused = store.finishRun(run.id, "aborted");
      assert.equal(runProgress({ ...paused, usage: undefined }, "closed").next, "check-cost");
      assert.equal(runProgress({ ...paused, costUsd: 5 }, "closed").next, "check-cost");
      const revision = agentRunRevision(paused);
      assert.throws(() => reviewedMissionGoal(root, run.id, "0".repeat(64)));
      if (source) {
        assert.throws(() => reviewedMissionGoal(root, run.id, revision));
        const review = (owner = source.sessionId) =>
          workbenchRequest(
            {
              cwd: root,
              workspaceMode: "task",
              config: ConfigSchema.parse({}),
              loop: { getSessionId: () => owner },
            },
            { action: "candidate", runId: run.id, revision },
            async () => [],
            () => true,
          );
        await assert.rejects(review("another"), /Stale review/);
        const unchanged = await review();
        assert.ok("changes" in unchanged && !unchanged.local);
        const target = join(root, "page.html");
        writeFileSync(target, "My local revision");
        const response = await review();
        assert.ok("changes" in response);
        assert.deepEqual(response.local, [{ file: "page.html", text: "My local revision" }]);
        writeFileSync(target, Buffer.from([0, 1, 2]));
        const hidden = await review();
        assert.ok("changes" in hidden);
        assert.deepEqual(hidden.local, [{ file: "page.html", text: null }]);
        writeFileSync(target, "<p>Original</p>");
        const restored = await review();
        assert.ok("changes" in restored && !restored.local);
      } else assert.equal(reviewedMissionGoal(root, run.id, revision), "original goal");
    }
    const tricky = ["中文.txt", "space name.txt", "[abc].md", "diff --git a.txt"];
    for (const name of tricky)
      writeFileSync(join(session.path, name), "diff --git a/b b/b\n" + name);
    manager.checkpointIntegration(session);
    const updated = manager.identifyWorkspace(session.path);
    if (updated === "main") assert.fail();
    const batch = manager.previewIntegration({ ...handoff, workspace: updated });
    for (const name of tricky) {
      const item = batch.changes.find(row => row.file === name);
      assert.equal(
        item?.patch,
        git(
          "--literal-pathspecs",
          "diff",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "--full-index",
          batch.base,
          batch.head,
          "--",
          name,
        ).toString(),
      );
    }
    writeFileSync(page, "new work");
    assert.throws(() => manager.previewIntegration({ ...handoff, workspace: updated }), /changed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
