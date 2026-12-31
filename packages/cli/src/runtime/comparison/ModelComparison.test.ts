import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { compareModels } from "./ModelComparison.js";
import { comparisonReport } from "./ComparisonReport.js";
import { comparisonWorker } from "./ComparisonWorker.js";

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cb-cmp-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.email", "test@example.org");
  git("config", "user.name", "Fixture");
  writeFileSync(join(root, ".gitignore"), ".cobun/\n");
  writeFileSync(join(root, "original.txt"), "base\n");
  git("add", ".");
  git("commit", "-qm", "base");
  writeFileSync(join(root, "original.txt"), "unsaved\n");
  return { root, git };
}
test("parallel candidates share dirty input and export independent patches without touching the original", async t => {
  const { root, git } = fixture(t);
  const manager = new WorktreeManager(root);
  const models = ["one", "two"];
  const report = comparisonReport(root, "test", models, false);
  const ids = new Set<string>();
  const results = await compareModels(
    root,
    models,
    async (model, ref) => {
      ids.add(ref.head);
      const directory = manager.reopenWorkspace(ref);
      assert.equal(readFileSync(join(directory, "original.txt"), "utf8"), "unsaved\n");
      writeFileSync(join(directory, "candidate.txt"), model + "\n");
      return { status: "completed", text: "<script>" };
    },
    report.save,
    new AbortController().signal,
  );
  assert.equal(ids.size, 1);
  for (const [i, result] of results.entries()) {
    assert.equal(result.status, "completed", result.text);
    assert.deepEqual(result.changes.map(c => c.file), ["candidate.txt"]);
    const patch = readFileSync(join(root, ".cobun/comparisons/test/" + i + ".patch"), "utf8");
    assert.ok(patch.includes("+" + models[i]));
    git("apply", "--check", join(root, ".cobun/comparisons/test/" + i + ".patch"));
  }
  assert.match(readFileSync(report.path, "utf8"), /&lt;script&gt;/);
  assert.equal(existsSync(join(root, "candidate.txt")), false);
  assert.equal(git("status", "--porcelain"), " M original.txt\n");
  assert.doesNotMatch(git("branch"), /cobun-wt/);
});
test("a failed model does not discard the other answer", async t => {
  const { root } = fixture(t);
  const saved: string[] = [];
  await compareModels(
    root,
    ["one", "two"],
    async model => {
      if (model === "two") throw Error("provider failure");
      return { status: "completed", text: "one" };
    },
    (_, r) => saved.push(r.status),
    new AbortController().signal,
  );
  assert.deepEqual(saved.sort(), ["completed", "failed"]);
});
test("supervised comparison forwards prompt via stdin and refuses incomplete exits", async t => {
  const { root } = fixture(t);
  const entry = join(root, "fixture.mjs");
  writeFileSync(
    entry,
    `let text=""; for await(const c of process.stdin)text+=c;
 console.log(JSON.stringify({status:"completed",text}));if(text==="fail")process.exitCode=1;`,
  );
  const run = (prompt: string) =>
    comparisonWorker(
      root,
      "provider",
      "one",
      prompt,
      {},
      1,
      false,
      new AbortController().signal,
      entry,
    );
  assert.equal((await run("测试")).text, "测试");
  await assert.rejects(run("fail"));
});
