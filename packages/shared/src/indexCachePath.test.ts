import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { indexWorkspaceScope } from "./indexCachePath.js";

it("resolves reftable branches and detached commits while tracking same-branch ref changes", t => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-reftable-"));
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ], { cwd, stdio: "ignore" });
  try {
    const init = spawnSync("git", ["init", "--ref-format=reftable", "-b", "main"], {
      cwd,
      encoding: "utf8",
    });
    if (init.error) throw init.error;
    if (init.status !== 0 && /unknown option.*ref-format/.test(init.stderr)) {
      t.skip("Installed Git does not support reftable.");
      return;
    }
    assert.equal(init.status, 0, init.stderr);
    git("commit", "--allow-empty", "-m", "first");
    git("tag", "first");
    const first = indexWorkspaceScope(cwd);
    assert.deepEqual(indexWorkspaceScope(cwd), first);

    git("commit", "--allow-empty", "-m", "second");
    const committed = indexWorkspaceScope(cwd);
    assert.equal(committed.root, first.root);
    assert.notEqual(committed.checkout, first.checkout);

    git("checkout", "-b", "another");
    assert.notEqual(indexWorkspaceScope(cwd).root, first.root);

    git("checkout", "--detach", "first");
    const detached = indexWorkspaceScope(cwd);
    git("checkout", "--detach", "main");
    assert.notEqual(indexWorkspaceScope(cwd).root, detached.root);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
