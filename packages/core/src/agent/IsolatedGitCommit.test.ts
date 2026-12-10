import { execFileSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { prepareIsolatedGitCommit } from "./IsolatedGitCommit.js";

describe("prepareIsolatedGitCommit", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-isolated-commit-"));
    execFileSync("git", ["init"], { cwd, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "cobun@example.invalid"], {
      cwd,
    });
    execFileSync("git", ["config", "user.name", "CoBun Test"], { cwd });
    writeFileSync(join(cwd, "agent.txt"), "base\n", "utf8");
    writeFileSync(join(cwd, "user.txt"), "base\n", "utf8");
    execFileSync("git", ["add", "."], { cwd });
    execFileSync("git", ["commit", "-m", "initial"], { cwd, stdio: "ignore" });
  });

  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("commits only CoBun paths and preserves unrelated staged changes", () => {
    writeFileSync(join(cwd, "agent.txt"), "agent change\n", "utf8");
    writeFileSync(join(cwd, "user.txt"), "user staged\n", "utf8");
    execFileSync("git", ["add", "user.txt"], { cwd });

    const prepared = prepareIsolatedGitCommit(cwd, ["agent.txt"]);
    expect(prepared.diff).toContain("agent change");
    expect(prepared.diff).not.toContain("user staged");
    try {
      prepared.commit("test: isolated agent change");
    } finally {
      prepared.dispose();
    }

    expect(
      execFileSync("git", ["show", "--format=", "--name-only", "HEAD"], {
        cwd,
        encoding: "utf8",
      }).trim(),
    ).toBe("agent.txt");
    expect(
      execFileSync("git", ["diff", "--cached", "--name-only"], {
        cwd,
        encoding: "utf8",
      }).trim(),
    ).toBe("user.txt");
    expect(readFileSync(join(cwd, "user.txt"), "utf8")).toBe("user staged\n");
  });

  it("fails closed when a user-staged path overlaps an CoBun path", () => {
    writeFileSync(join(cwd, "agent.txt"), "user staged version\n", "utf8");
    execFileSync("git", ["add", "agent.txt"], { cwd });
    writeFileSync(join(cwd, "agent.txt"), "later working version\n", "utf8");

    expect(() => prepareIsolatedGitCommit(cwd, ["agent.txt"])).toThrow(
      /user-staged changes overlap/i,
    );
    expect(
      execFileSync("git", ["show", ":agent.txt"], {
        cwd,
        encoding: "utf8",
      }),
    ).toBe("user staged version\n");
  });

  it("rejects paths outside the workspace", () => {
    expect(() => prepareIsolatedGitCommit(cwd, ["../outside.txt"])).toThrow(
      /outside workspace boundary/i,
    );
  });

  it("detects staged overlap when invoked from a repository subdirectory", () => {
    const subdir = join(cwd, "packages", "sub");
    mkdirSync(subdir, { recursive: true });
    writeFileSync(join(subdir, "mod.ts"), "base\n", "utf8");
    execFileSync("git", ["add", "."], { cwd });
    execFileSync("git", ["commit", "-m", "add sub"], { cwd, stdio: "ignore" });

    writeFileSync(join(subdir, "mod.ts"), "user staged\n", "utf8");
    execFileSync("git", ["add", "packages/sub/mod.ts"], { cwd });
    writeFileSync(join(subdir, "mod.ts"), "agent edit\n", "utf8");

    expect(() => prepareIsolatedGitCommit(subdir, ["mod.ts"])).toThrow(
      /user-staged changes overlap/i,
    );
  });
});
