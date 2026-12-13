import { describe, it, expect, beforeEach, afterEach } from "../../../scripts/testing/support.mjs";
import fs from "fs";
import path from "path";
import { tmpdir } from "os";
import { WorktreeManager } from "./WorktreeManager.js";
import { execSync } from "child_process";

describe("WorktreeManager Tests", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = path.join(tmpdir(), `cobun-wt-test-${Date.now()}`);
    fs.mkdirSync(cwd, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(cwd)) {
      try {
        // Clean up any remaining worktrees
        execSync("git worktree prune", { cwd, stdio: "ignore" });
      } catch {}
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("keeps managed worktrees out of a redirected runtime folder", () => {
    initializeRepository(cwd);
    const other = path.join(cwd, "user");
    fs.mkdirSync(other);
    fs.mkdirSync(path.join(cwd, ".cobun"), { recursive: true });
    fs.symlinkSync(other, path.join(cwd, ".cobun", "worktrees"), "junction");
    const manager = new WorktreeManager(cwd);
    expect(() => manager.createWorktree("writer")).toThrow("real directory");
    expect(fs.readdirSync(other)).toEqual([]);
  });

  for (const change of ["switch", "advance", "writer"]) {
    it("preserves both workspaces on revision drift: " + change, () => {
      initializeRepository(cwd);
      const manager = new WorktreeManager(cwd);
      fs.writeFileSync(path.join(cwd, "user"), "pending");
      const session = manager.createWorktree("revision", { snapshotWorkingTree: true });
      const project = change === "writer" ? session.path : cwd;
      execSync(
        change === "advance" ? "git commit --allow-empty -m advanced" : "git checkout -qb other",
        { cwd: project, stdio: "ignore" },
      );
      fs.writeFileSync(path.join(session.path, "new.txt"), "result");
      const before = execSync("git rev-parse HEAD", { cwd: project, encoding: "utf8" });
      expect(manager.mergeAndCleanup(session)).toMatchObject({ success: false, preserved: true });
      expect(execSync("git rev-parse HEAD", { cwd: project, encoding: "utf8" })).toBe(before);
      expect(fs.existsSync(path.join(cwd, "new.txt"))).toBe(false);
      expect(fs.readFileSync(path.join(session.path, "new.txt"), "utf8")).toBe("result");
    });
  }

  it("never cancels a merge the user started before promotion", () => {
    initializeRepository(cwd);
    const git = (command: string) =>
      execSync("git " + command, { cwd, stdio: "pipe", encoding: "utf8" }).trim();
    const manager = new WorktreeManager(cwd);
    const session = manager.createWorktree("merge-in-progress");
    fs.writeFileSync(path.join(session.path, "agent.md"), "result");
    git("checkout -qb user-work");
    fs.writeFileSync(path.join(cwd, "user.md"), "pending merge");
    git("add user.md");
    git("commit -qm user");
    const mergeHead = git("rev-parse HEAD");
    git("checkout -q -");
    git("merge --no-ff --no-commit user-work");
    expect(manager.mergeAndCleanup(session)).toMatchObject({ success: false, preserved: true });
    expect(git("rev-parse MERGE_HEAD")).toBe(mergeHead);
    expect(git("show :user.md")).toBe("pending merge");
  });

  it("refuses post-verification edits even when the writer changes only known paths", () => {
    initializeRepository(cwd);
    const manager = new WorktreeManager(cwd);
    const source = manager.createWorktree("checked");
    const target = manager.createWorktree("destination");
    const file = path.join(source.path, "README.md");
    fs.writeFileSync(file, "verified");
    manager.pinWriter(source);
    fs.writeFileSync(file, "late change");
    expect(manager.integrateWorktrees([source], target)).toMatchObject({
      success: false,
      preserved: true,
    });
    expect(fs.readFileSync(path.join(target.path, "README.md"), "utf8")).toBe("hello");
    expect(fs.readFileSync(file, "utf8")).toBe("late change");
  });

  it("never removes an existing worktree when a generated id collides", () => {
    initializeRepository(cwd);
    const manager = new WorktreeManager(cwd);
    const first = manager.createWorktree("existing");
    fs.writeFileSync(path.join(first.path, "pending.txt"), "pending");
    expect(() => manager.createWorktree("existing")).toThrow();
    expect(fs.readFileSync(path.join(first.path, "pending.txt"), "utf8")).toBe("pending");
    manager.discardWorktree(first);
  });

  it("should throw error if not a git repository", () => {
    const manager = new WorktreeManager(cwd);
    expect(() => manager.createWorktree("sub-1")).toThrow(
      "not a git repository",
    );
  });

  it("should create worktree, commit file, merge back, and prune successfully", () => {
    // 1. Initialize git repo in cwd
    try {
      execSync("git init", { cwd, stdio: "ignore" });
      execSync("git config user.name test", { cwd, stdio: "ignore" });
      execSync("git config user.email test@example.com", {
        cwd,
        stdio: "ignore",
      });

      // Git needs at least one commit before we can create worktree off HEAD
      fs.writeFileSync(path.join(cwd, "README.md"), "hello", "utf8");
      execSync("git add README.md", { cwd, stdio: "ignore" });
      execSync('git commit -m "initial commit"', { cwd, stdio: "ignore" });
    } catch {
      // Git command failed (e.g. git not installed on windows test system)
      // Skip test gracefully
      return;
    }

    const manager = new WorktreeManager(cwd);

    // 2. Create worktree
    const session = manager.createWorktree("sub-1");
    expect(fs.existsSync(session.path)).toBe(true);
    expect(fs.existsSync(path.join(session.path, "README.md"))).toBe(true);

    // 3. Write new file inside worktree
    const newFilePath = path.join(session.path, "sub-file.txt");
    fs.writeFileSync(newFilePath, "subagent edit", "utf8");

    // 4. Merge and clean up
    const mergeRes = manager.mergeAndCleanup(session);
    expect(mergeRes.success).toBe(true);

    // 5. Verify the file is now in the main workspace and worktree directory is cleaned up
    expect(fs.existsSync(path.join(cwd, "sub-file.txt"))).toBe(true);
    expect(fs.readFileSync(path.join(cwd, "sub-file.txt"), "utf8")).toBe(
      "subagent edit",
    );
    expect(fs.existsSync(session.path)).toBe(false);
  });

  it("rejects traversal subagent ids", () => {
    initializeRepository(cwd);
    const manager = new WorktreeManager(cwd);

    expect(() => manager.createWorktree("../../outside")).toThrow(
      "Invalid subagent id",
    );
  });

  it("preserves a dirty baseline and applies only the agent delta", () => {
    initializeRepository(cwd);
    fs.writeFileSync(path.join(cwd, "README.md"), "user draft", "utf8");
    fs.writeFileSync(path.join(cwd, "notes.txt"), "untracked context", "utf8");
    fs.writeFileSync(path.join(cwd, ".env"), "SECRET=hidden", "utf8");
    fs.mkdirSync(path.join(cwd, ".aws"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, ".aws", "credentials"),
      "aws_secret_access_key=hidden",
      "utf8",
    );
    fs.mkdirSync(path.join(cwd, "certs"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, "certs", "client.key"),
      "private key",
      "utf8",
    );
    fs.writeFileSync(
      path.join(cwd, "client_secret_local.json"),
      "oauth secret",
      "utf8",
    );
    const manager = new WorktreeManager(cwd);

    const session = manager.createWorktree("dirty-baseline", {
      snapshotWorkingTree: true,
    });
    expect(fs.readFileSync(path.join(session.path, "README.md"), "utf8")).toBe(
      "user draft",
    );
    expect(fs.readFileSync(path.join(session.path, "notes.txt"), "utf8")).toBe(
      "untracked context",
    );
    expect(fs.existsSync(path.join(session.path, ".env"))).toBe(false);
    expect(fs.existsSync(path.join(session.path, ".aws", "credentials"))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(session.path, "certs", "client.key"))).toBe(
      false,
    );
    expect(
      fs.existsSync(path.join(session.path, "client_secret_local.json")),
    ).toBe(false);
    fs.writeFileSync(
      path.join(session.path, "agent.txt"),
      "agent delta",
      "utf8",
    );

    expect(manager.mergeAndCleanup(session).success).toBe(true);
    expect(fs.readFileSync(path.join(cwd, "README.md"), "utf8")).toBe(
      "user draft",
    );
    expect(fs.readFileSync(path.join(cwd, "notes.txt"), "utf8")).toBe(
      "untracked context",
    );
    expect(fs.readFileSync(path.join(cwd, "agent.txt"), "utf8")).toBe(
      "agent delta",
    );
  });

  it("preserves the worktree when committing changes fails", () => {
    initializeRepository(cwd);
    const manager = new WorktreeManager(cwd);
    const session = manager.createWorktree("commit-failure");
    fs.writeFileSync(
      path.join(session.path, "important.txt"),
      "keep me",
      "utf8",
    );
    const rawGitDir = execSync("git rev-parse --git-dir", {
      cwd: session.path,
      encoding: "utf8",
    }).trim();
    const gitDir = path.isAbsolute(rawGitDir)
      ? rawGitDir
      : path.resolve(session.path, rawGitDir);
    fs.writeFileSync(path.join(gitDir, "index.lock"), "locked", "utf8");

    const result = manager.mergeAndCleanup(session);

    expect(result.success).toBe(false);
    expect(result.preserved).toBe(true);
    expect(
      fs.readFileSync(path.join(session.path, "important.txt"), "utf8"),
    ).toBe("keep me");
    fs.rmSync(path.join(gitDir, "index.lock"), { force: true });
    manager.discardWorktree(session);
  });

  it("checks both sides of a staged rename before allowing a scoped writer to integrate", () => {
    initializeRepository(cwd);
    const manager = new WorktreeManager(cwd);
    const writer = manager.createWorktree("writer-rename", { snapshotWorkingTree: true });
    try {
      execSync("git mv README.md owned.md", { cwd: writer.path });
      expect(manager.listChangedFiles(writer)).toEqual(["README.md", "owned.md"]);
    } finally {
      manager.discardWorktree(writer);
    }
  });

  it("integrates independent writers before one atomic main-workspace merge", () => {
    initializeRepository(cwd);
    fs.writeFileSync(path.join(cwd, "README.md"), "user draft", "utf8");
    const manager = new WorktreeManager(cwd);
    const first = manager.createWorktree("writer-a", {
      snapshotWorkingTree: true,
    });
    const second = manager.createWorktree("writer-b", {
      snapshotWorkingTree: true,
    });
    const integration = manager.createWorktree("integration", {
      snapshotWorkingTree: true,
    });
    fs.writeFileSync(path.join(first.path, "a.txt"), "alpha", "utf8");
    fs.writeFileSync(path.join(second.path, "b.txt"), "beta", "utf8");

    expect(manager.listChangedFiles(first)).toEqual(["a.txt"]);
    expect(manager.listChangedFiles(second)).toEqual(["b.txt"]);

    const integrated = manager.integrateWorktrees([first, second], integration);

    expect(integrated).toMatchObject({
      success: true,
      integratedCount: 2,
    });
    expect(fs.existsSync(first.path)).toBe(false);
    expect(fs.existsSync(second.path)).toBe(false);
    expect(fs.readFileSync(path.join(integration.path, "a.txt"), "utf8")).toBe(
      "alpha",
    );
    expect(fs.readFileSync(path.join(integration.path, "b.txt"), "utf8")).toBe(
      "beta",
    );
    expect(fs.existsSync(path.join(cwd, "a.txt"))).toBe(false);
    expect(fs.existsSync(path.join(cwd, "b.txt"))).toBe(false);

    expect(manager.mergeAndCleanup(integration).success).toBe(true);
    expect(fs.readFileSync(path.join(cwd, "README.md"), "utf8")).toBe(
      "user draft",
    );
    expect(fs.readFileSync(path.join(cwd, "a.txt"), "utf8")).toBe("alpha");
    expect(fs.readFileSync(path.join(cwd, "b.txt"), "utf8")).toBe("beta");
  });

  it("rolls back the integration worktree when writer deltas conflict", () => {
    initializeRepository(cwd);
    const manager = new WorktreeManager(cwd);
    const first = manager.createWorktree("conflict-a", {
      snapshotWorkingTree: true,
    });
    const second = manager.createWorktree("conflict-b", {
      snapshotWorkingTree: true,
    });
    const integration = manager.createWorktree("conflict-integration", {
      snapshotWorkingTree: true,
    });
    fs.writeFileSync(path.join(first.path, "README.md"), "alpha", "utf8");
    fs.writeFileSync(path.join(second.path, "README.md"), "beta", "utf8");

    const extra = path.join(integration.path, "unrelated");
    fs.writeFileSync(extra, "concurrent");
    const result = manager.integrateWorktrees([first, second], integration);
    expect(fs.readFileSync(extra, "utf8")).toBe("concurrent");

    expect(result).toMatchObject({ success: false, preserved: true });
    expect(result.error).toContain("Failed to integrate writer changes");
    expect(
      fs.readFileSync(path.join(integration.path, "README.md"), "utf8"),
    ).toBe("hello");
    expect(fs.existsSync(first.path)).toBe(true);
    expect(fs.existsSync(second.path)).toBe(true);
    manager.discardWorktree(first);
    manager.discardWorktree(second);
    manager.discardWorktree(integration);
  });

  it("merges a writer when the project already ignores the runtime directory", () => {
    initializeRepository(cwd);
    fs.writeFileSync(path.join(cwd, ".gitignore"), ".cobun/\n");
    const manager = new WorktreeManager(cwd);
    const session = manager.createWorktree("ignored-runtime", { snapshotWorkingTree: true });
    fs.mkdirSync(path.join(session.path, ".cobun"));
    fs.writeFileSync(path.join(session.path, ".cobun", "state.json"), "private");
    fs.writeFileSync(path.join(session.path, "work.txt"), "change");
    expect(manager.mergeAndCleanup(session)).toEqual({ success: true });
    expect(fs.readFileSync(path.join(cwd, "work.txt"), "utf8")).toBe("change");
    expect(fs.existsSync(session.path)).toBe(false);
  });

  it("excludes .cobun runtime artifacts when committing and merging worktree changes", () => {
    initializeRepository(cwd);
    const manager = new WorktreeManager(cwd);
    const session = manager.createWorktree("exclude-cobun", { snapshotWorkingTree: true });
    fs.mkdirSync(path.join(session.path, ".cobun"), { recursive: true });
    fs.writeFileSync(path.join(session.path, ".cobun", "state.json"), '{"secret":1}', "utf8");
    fs.writeFileSync(path.join(session.path, "feature.txt"), "kept", "utf8");

    expect(manager.mergeAndCleanup(session).success).toBe(true);
    expect(fs.readFileSync(path.join(cwd, "feature.txt"), "utf8")).toBe("kept");
    expect(fs.existsSync(path.join(cwd, ".cobun", "state.json"))).toBe(false);
  });
});

function initializeRepository(cwd: string): void {
  execSync("git init", { cwd, stdio: "ignore" });
  execSync("git config user.name test", { cwd, stdio: "ignore" });
  execSync("git config user.email test@example.com", { cwd, stdio: "ignore" });
  fs.writeFileSync(path.join(cwd, "README.md"), "hello", "utf8");
  execSync("git add README.md", { cwd, stdio: "ignore" });
  execSync('git commit -m "initial commit"', { cwd, stdio: "ignore" });
}
