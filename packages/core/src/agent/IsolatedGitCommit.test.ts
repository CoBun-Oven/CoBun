import { execFileSync, spawn } from "child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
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

  it("commits only CoBun paths and preserves unrelated staged changes", async () => {
    writeFileSync(join(cwd, "agent.txt"), "agent change\n", "utf8");
    writeFileSync(join(cwd, "user.txt"), "user staged\n", "utf8");
    execFileSync("git", ["add", "user.txt"], { cwd });

    const prepared = prepareIsolatedGitCommit(cwd, ["agent.txt"]);
    expect(prepared.diff).toContain("agent change");
    expect(prepared.diff).not.toContain("user staged");
    try {
      await prepared.commit("test: isolated agent change");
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

  it.skipIf(process.platform === "win32")(
    "commits a POSIX filename containing a literal backslash",
    async () => {
      const name = "draft\\notes.txt";
      writeFileSync(join(cwd, name), "draft notes");
      const commit = prepareIsolatedGitCommit(cwd, [name]);
      try {
        await commit.commit("test: record literal filename");
      } finally {
        commit.dispose();
      }
      expect(
        execFileSync("git", ["ls-tree", "-z", "--name-only", "HEAD"], { cwd, encoding: "utf8" })
          .split("\0"),
      ).toContain(name);
    },
  );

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

  it("preserves a newer staged version of the same file while a commit message is being generated", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
    const head = git("rev-parse", "HEAD");
    const target = join(cwd, "agent.txt");
    writeFileSync(target, "verified work");
    const prepared = prepareIsolatedGitCommit(cwd, ["agent.txt"]);
    try {
      writeFileSync(target, "user staged");
      git("add", "agent.txt");
      writeFileSync(target, "verified work");
      await expect(prepared.commit("test: race")).rejects.toThrow(/staged.*overlap/i);
      expect(git("rev-parse", "HEAD")).toBe(head);
      expect(git("show", ":agent.txt")).toBe("user staged");
      expect(readFileSync(target, "utf8")).toBe("verified work");
    } finally {
      prepared.dispose();
    }
  });

  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();

  for (const change of ["new commit", "different branch at the same commit"]) {
    it(`refuses a prepared commit after a ${change}`, async () => {
      writeFileSync(join(cwd, "agent.txt"), "verified");
      const prepared = prepareIsolatedGitCommit(cwd, ["agent.txt"]);
      if (change === "new commit") git("commit", "--allow-empty", "-qm", "concurrent");
      else git("switch", "-qc", "other");
      const head = git("rev-parse", "HEAD");
      await expect(prepared.commit("stale")).rejects.toThrow(/HEAD|branch/);
      expect(git("rev-parse", "HEAD")).toBe(head);
      expect(git("diff", "--cached", "--name-only")).toBe("");
      expect(readFileSync(join(cwd, "agent.txt"), "utf8")).toBe("verified");
    });
  }

  it("preserves a user's completely emptied index and commits a new file from a subdirectory", async () => {
    const project = join(cwd, "sub");
    mkdirSync(project);
    writeFileSync(join(project, "new file"), "new");
    const prepared = prepareIsolatedGitCommit(project, ["new file"]);
    git("rm", "-q", "--cached", "agent.txt", "user.txt");
    await prepared.commit("add only the new file");
    expect(git("show", "--format=", "--name-only", "HEAD")).toBe("sub/new file");
    expect(git("diff", "--cached", "--name-status")).toBe("D\tagent.txt\nD\tuser.txt");
    expect(git("ls-files")).toBe("sub/new file");
  });

  it("preserves late intent-to-add and rejects a competing index lock", async () => {
    writeFileSync(join(cwd, "new.txt"), "content");
    const first = prepareIsolatedGitCommit(cwd, ["new.txt"]);
    git("add", "-N", "new.txt");
    const intent = git("ls-files", "--debug", "new.txt");
    await expect(first.commit("overlapped")).rejects.toThrow(/overlap/);
    expect(git("ls-files", "--debug", "new.txt")).toBe(intent);
    writeFileSync(join(cwd, "agent.txt"), "agent");
    const second = prepareIsolatedGitCommit(cwd, ["agent.txt"]);
    const head = git("rev-parse", "HEAD");
    const lock = join(cwd, ".git", "index.lock");
    writeFileSync(lock, "external lock");
    await expect(second.commit("locked")).rejects.toThrow(/index.lock/);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(lock, "utf8")).toBe("external lock");
    expect(existsSync(join(cwd, ".git", "HEAD.lock"))).toBe(false);
  });

  it("creates an initial commit and supports detached HEAD without moving the original branch", async () => {
    const sub = join(cwd, "fresh");
    mkdirSync(sub);
    const run = (...args: string[]) =>
      execFileSync("git", args, { cwd: sub, encoding: "utf8" }).trimEnd();
    run("init", "-q", "-b", "initial");
    run("config", "user.name", "test");
    run("config", "user.email", "test@example.invalid");
    writeFileSync(join(sub, "a"), "first");
    await prepareIsolatedGitCommit(sub, ["a"]).commit("first");
    const head = run("rev-parse", "HEAD");
    run("checkout", "-q", "--detach");
    rmSync(join(sub, "a"));
    await prepareIsolatedGitCommit(sub, ["a"]).commit("remove");
    expect(run("ls-tree", "--name-only", "HEAD")).toBe("");
    expect(run("rev-parse", "initial")).toBe(head);
    expect(run("status", "--porcelain")).toBe("");
  });

  it("lets only one concurrent publisher advance a given base", async () => {
    const names = ["agent.txt", "user.txt"];
    const prepared = names.map(name => {
      writeFileSync(join(cwd, name), "verified " + name);
      return prepareIsolatedGitCommit(cwd, [name]);
    });
    const results = await Promise.allSettled(
      prepared.map((entry, i) => entry.commit("publish " + names[i])),
    );
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const winner = results.findIndex(result => result.status === "fulfilled");
    expect(git("show", "--format=", "--name-only", "HEAD")).toBe(names[winner]);
    expect(git("diff", "--cached", "--name-only")).toBe("");
    expect(git("diff", "--name-only")).toBe(names[1 - winner]);
  });

  it("finishes the admitted transaction if the agent dies between index update and HEAD publication", async () => {
    const hooks = join(cwd, ".git", "hooks");
    const signal = join(cwd, ".git", "stage-written"),
      proceed = join(cwd, ".git", "continue-publication");
    writeFileSync(
      join(hooks, "post-index-change"),
      [
        "#!/bin/sh",
        "test -e .git/HEAD.lock || exit 0",
        "echo ready > .git/stage-written",
        "i=0",
        'while test ! -e .git/continue-publication && test "$i" -lt 300; do sleep 0.05; i=$((i+1)); done',
      ].join("\n"),
      { mode: 0o755 },
    );
    git("config", "core.hooksPath", hooks);
    writeFileSync(join(cwd, "user.txt"), "independent staged version");
    git("add", "user.txt");
    writeFileSync(join(cwd, "agent.txt"), "verified");
    const module = new URL("./IsolatedGitCommit.ts", import.meta.url).href;
    const child = spawn(process.execPath, [
      "--import",
      new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
      "--input-type=module",
      "-e",
      `import {prepareIsolatedGitCommit} from ${
        JSON.stringify(module)
      }; await prepareIsolatedGitCommit(process.cwd(), ["agent.txt"]).commit("survived");`,
    ], { cwd, stdio: "ignore" });
    const exited = once(child, "exit");
    const wait = async (ready: () => boolean) => {
      const deadline = Date.now() + 10_000;
      while (!ready() && Date.now() < deadline) await delay(25);
      expect(ready()).toBe(true);
    };
    try {
      await wait(() => existsSync(signal));
      expect(git("log", "-1", "--format=%s")).toBe("initial");
      child.kill("SIGKILL");
      await exited;
      writeFileSync(proceed, "continue");
      await wait(() => git("log", "-1", "--format=%s") === "survived");
      expect(git("show", "HEAD:agent.txt")).toBe("verified");
      expect(git("show", ":user.txt")).toBe("independent staged version");
      expect(git("diff", "--cached", "--name-only")).toBe("user.txt");
      expect(git("diff", "--name-only")).toBe("");
    } finally {
      writeFileSync(proceed, "continue");
      child.kill("SIGKILL");
      await exited;
    }
  });

  it("rejects changed preview bytes and releases temporary indexes before waiting for the message", async () => {
    writeFileSync(join(cwd, "agent.txt"), "original preview");
    const head = git("rev-parse", "HEAD");
    const prepared = prepareIsolatedGitCommit(cwd, ["agent.txt"]);
    expect(readdirSync(join(cwd, ".git")).filter(name => name.startsWith("cobun-commit-"))).toEqual(
      [],
    );
    writeFileSync(join(cwd, "agent.txt"), "later editor version");
    await expect(prepared.commit("stale")).rejects.toThrow(/contents changed/);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("show", ":agent.txt")).toBe("base");
    expect(readFileSync(join(cwd, "agent.txt"), "utf8")).toBe("later editor version");
  });

  it("publishes in the linked worktree despite inherited repository selectors", async () => {
    const head = git("rev-parse", "HEAD");
    const worktree = join(cwd, "linked");
    git("worktree", "add", "-q", "-b", "linked", worktree);
    writeFileSync(join(cwd, "user.txt"), "main staging");
    git("add", "user.txt");
    writeFileSync(join(worktree, "agent.txt"), "linked edit");
    const prepared = prepareIsolatedGitCommit(worktree, ["agent.txt"], {
      ...process.env,
      GIT_DIR: join(cwd, ".git"),
      GIT_INDEX_FILE: join(cwd, ".git", "index"),
      GIT_WORK_TREE: cwd,
    });
    const id = await prepared.commit("linked only");
    expect(git("rev-parse", "linked")).toBe(id);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("show", ":user.txt")).toBe("main staging");
    expect(git("-C", worktree, "status", "--porcelain")).toBe("");
  });

  it("honors commit signing and leaves both HEAD and staging alone if signing fails", async () => {
    writeFileSync(join(cwd, "agent.txt"), "verified");
    git("config", "commit.gpgSign", "true");
    git("config", "gpg.format", "openpgp");
    git("config", "gpg.program", join(cwd, "unavailable-test-signer"));
    const head = git("rev-parse", "HEAD");
    await expect(prepareIsolatedGitCommit(cwd, ["agent.txt"]).commit("must sign")).rejects
      .toThrow();
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("diff", "--cached", "--name-only")).toBe("");
  });

  it("runs the message and post-commit hooks against isolated staging and reports a notification failure", async () => {
    const hooks = join(cwd, ".git", "hooks");
    git("config", "core.hooksPath", hooks);
    writeFileSync(join(hooks, "prepare-commit-msg"), '#!/bin/sh\necho "from hook" >> "$1"\n', {
      mode: 0o755,
    });
    writeFileSync(
      join(hooks, "post-commit"),
      "#!/bin/sh\ngit add -- user.txt || exit 1\nexit 2\n",
      { mode: 0o755 },
    );
    writeFileSync(join(cwd, "agent.txt"), "verified");
    writeFileSync(join(cwd, "user.txt"), "staged earlier");
    git("add", "user.txt");
    writeFileSync(join(cwd, "user.txt"), "later working bytes");
    const warnings: string[] = [];
    const id = await prepareIsolatedGitCommit(cwd, ["agent.txt"]).commit(
      "subject",
      warning => {
        warnings.push(warning);
        throw new Error("Notification observer closed");
      },
    );
    expect(id).toBe(git("rev-parse", "HEAD"));
    expect(git("log", "-1", "--format=%B")).toBe("subject\nfrom hook");
    expect(warnings.join(" ")).toContain("post-commit notification failed");
    expect(git("show", ":user.txt")).toBe("staged earlier");
    expect(readFileSync(join(cwd, "user.txt"), "utf8")).toBe("later working bytes");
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
