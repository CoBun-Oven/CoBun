import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { collectWorkspaceDiff } from "./WorkspaceDiffSummary.js";

describe("WorkspaceDiffSummary", () => {
  let repoDir: string;

  beforeEach(() => {
    repoDir = mkdtempSync(join(tmpdir(), "cobun-diff-test-"));
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" });
    writeFileSync(join(repoDir, "app.ts"), "export const a = 1;\n");
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  it("reports clean workspace and renders unstaged/staged diffs scoped to safe paths", () => {
    expect(collectWorkspaceDiff(repoDir, "", "en")).toMatchObject({
      ok: true,
      plainOutput: "✔ Working tree clean.",
    });

    writeFileSync(join(repoDir, "app.ts"), "export const a = 2;\n");
    const unstaged = collectWorkspaceDiff(repoDir, "", "en");
    expect(unstaged.ok).toBe(true);
    expect(unstaged.plainOutput).toContain("-export const a = 1;");
    expect(unstaged.plainOutput).toContain("+export const a = 2;");

    execFileSync("git", ["add", "app.ts"], { cwd: repoDir, stdio: "ignore" });
    const staged = collectWorkspaceDiff(repoDir, "--staged app.ts", "en");
    expect(staged.ok).toBe(true);
    expect(staged.plainOutput).toContain("Staged changes");
    expect(staged.plainOutput).toContain("+export const a = 2;");

    const escaped = collectWorkspaceDiff(repoDir, "../secret", "en");
    expect(escaped.ok).toBe(false);
  });
});
