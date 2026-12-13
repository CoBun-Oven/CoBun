import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSanitizedChildEnvironment,
  HIDDEN_CHILD_PROCESS_OPTIONS,
  resolveSafePath,
  readBoundedRegularFile,
} from "@cobun-oven/shared";
import { assertCommitIndexAvailable, type GitPublication } from "./GitRefTransaction.js";

export interface PreparedIsolatedGitCommit {
  diff: string;
  commit(message: string, onWarning?: (message: string) => void): Promise<string>;
  dispose(): void;
}

/** Pin the verified tree and publish only the task's paths, preserving concurrent user staging. */
export function prepareIsolatedGitCommit(
  cwd: string,
  requestedPaths: string[],
  environment?: NodeJS.ProcessEnv,
): PreparedIsolatedGitCommit {
  const env = { ...(environment ?? buildSanitizedChildEnvironment()) };
  // Repository selectors inherited from a parent Git hook must not redirect the
  // transaction away from the workspace or its linked worktree.
  for (const key of Object.keys(env)) {
    if (
      [
        "GIT_DIR",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
        "GIT_WORK_TREE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_PREFIX",
      ].includes(key.toUpperCase())
    ) delete env[key];
  }
  const git = (args: string[], index?: string, input?: Buffer | string): Buffer =>
    execFileSync("git", ["--no-optional-locks", ...args], {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      cwd,
      env: index ? { ...env, GIT_INDEX_FILE: index } : env,
      input,
      timeout: 120_000,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  // Remove exactly Git's line terminator; spaces and newlines are legal path characters.
  const line = (args: string[], index?: string) => git(args, index).toString().replace(/\n$/, "");
  const optional = (args: string[]): string | undefined => {
    try {
      return line(args);
    } catch (error) {
      if ((error as { status?: number }).status === 1) return undefined;
      throw error;
    }
  };
  const ref = optional(["symbolic-ref", "--quiet", "HEAD"]);
  const parent = optional(["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
  if (!ref && !parent) throw new Error("Unable to identify the current Git HEAD.");
  const base = parent ?? git(["mktree"], undefined, "").toString().trim();
  const gitDir = line(["rev-parse", "--absolute-git-dir"]);
  const root = line(["rev-parse", "--show-toplevel"]);
  const prefix = line(["rev-parse", "--show-prefix"]);
  const selections = [...new Set(requestedPaths)];
  const owned = new Set(selections.map(name => {
    const local = path.relative(cwd, resolveSafePath(cwd, name)).split(path.sep).join("/");
    if (!local) throw new Error("A commit must select individual files.");
    return prefix + local;
  }));
  if (!owned.size) throw new Error("No files were selected for commit.");
  const pathspecs = [...owned].map(file => `:(top,literal)${file}`);
  assertCommitIndexAvailable(cwd, env, base, pathspecs);
  function withSelectedTree<T>(inspect: (index: string, tree: string) => T): T {
    const directory = mkdtempSync(path.join(gitDir, "cobun-commit-"));
    const index = path.join(directory, "index");
    try {
      for (const name of selections) resolveSafePath(cwd, name);
      git(["read-tree", base], index);
      git(["add", "--", ...pathspecs], index);
      return inspect(index, line(["write-tree"], index));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  return withSelectedTree((index, tree) => {
    const diff = git(
      ["diff", "--binary", "--no-ext-diff", "--no-textconv", "--cached", base],
      index,
    )
      .toString().trim();
    // Limit the two-tree merge to changed leaves. Even a deliberately emptied user
    // index must not be mistaken for an initial checkout of the whole project.
    const raw = git([
      "-C",
      root,
      "diff-tree",
      "--no-relative",
      "--no-renames",
      "--no-abbrev",
      "-r",
      "--raw",
      "-z",
      base,
      tree,
    ]).toString().split("\0");
    const before: string[] = [], after: string[] = [];
    for (let i = 0; i < raw.length - 1; i += 2) {
      const name = raw[i + 1];
      if (!owned.has(name))
        throw new Error("Auto-commit would include a file outside the selected changes.");
      const [oldMode, newMode, oldId, newId] = raw[i].slice(1).split(" ");
      if (oldMode !== "000000") before.push(`${oldMode} ${oldId}\t${name}\0`);
      if (newMode !== "000000") after.push(`${newMode} ${newId}\t${name}\0`);
    }
    const partialTree = (entries: string[]) => {
      git(["read-tree", "--empty"], index);
      // --index-info takes repository-relative names even from a subdirectory.
      git(
        ["-C", root, "update-index", "-z", "--index-info"],
        index,
        entries.join(""),
      );
      return line(["write-tree"], index);
    };
    const oldPaths = partialTree(before);
    const newPaths = partialTree(after);
    let used = false;
    return {
      diff,
      dispose() {
        used = true;
      },
      async commit(message: string, onWarning?: (message: string) => void): Promise<string> {
        if (used) throw new Error("The isolated Git commit is closed.");
        used = true;
        if (!diff) throw new Error("No changes to commit.");
        const { next, subject } = withSelectedTree((previewIndex, current) => {
          if (current !== tree)
            throw new Error(
              "The selected contents changed after the commit preview. Verify the current files again.",
            );
          const messageFile = path.join(path.dirname(previewIndex), "COMMIT_EDITMSG");
          writeFileSync(messageFile, message + "\n", { mode: 0o600 });
          // git commit --no-verify still runs this hook. Give it the selected index only.
          git([
            "hook",
            "run",
            "--ignore-missing",
            "prepare-commit-msg",
            "--",
            messageFile,
            "message",
          ], previewIndex);
          if (line(["write-tree"], previewIndex) !== tree)
            throw new Error("The commit hook changed the verified selection.");
          const finalMessage = readBoundedRegularFile(messageFile, 1024 * 1024)?.trim();
          if (!finalMessage) throw new Error("The final commit message is empty.");
          const sign = optional(["config", "--type=bool", "--get", "commit.gpgSign"]) === "true";
          const next = line([
            "commit-tree",
            tree,
            ...(parent ? ["-p", parent] : []),
            ...(sign ? ["-S"] : []),
            "-m",
            finalMessage,
          ], previewIndex);
          return { next, subject: finalMessage.split(/\r?\n/)[0].slice(0, 4096) };
        });
        const request: GitPublication = {
          parent,
          next,
          base,
          branch: ref,
          oldPaths,
          newPaths,
          pathspecs,
          subject,
        };
        // The publisher owns both writes once it receives the complete request.
        // Losing the agent process mid-publication cannot strand its staged index.
        const publisher = fileURLToPath(new URL(
          import.meta.url.endsWith(".ts") ? "./GitRefTransaction.ts" : "./gitCommitPublisher.mjs",
          import.meta.url,
        ));
        const warning = await new Promise<string>((resolve, reject) => {
          const child = spawn(process.execPath, [publisher], {
            ...HIDDEN_CHILD_PROCESS_OPTIONS,
            // Keep the publisher outside the agent's Windows kill-on-exit job.
            detached: process.platform === "win32",
            cwd,
            env,
          });
          let stdout = "", stderr = "";
          child.stdout.setEncoding("utf8").on("data", (text: string) => {
            stdout = (stdout + text).slice(0, 1024);
          });
          child.stderr.setEncoding("utf8").on("data", (text: string) => {
            stderr = (stderr + text).slice(-64 * 1024);
          });
          child.once("error", reject);
          child.once("close", code => {
            if (code !== 0) reject(new Error(stderr.trim() || "Git publication failed."));
            else if (stdout.trim() !== next)
              reject(new Error("The Git publisher did not acknowledge the prepared commit."));
            else resolve(stderr.trim());
          });
          child.stdin.on("error", () => {});
          child.stdin.end(JSON.stringify(request));
        });
        if (warning && onWarning) {
          try {
            onWarning(warning);
          } catch {
            // A notification observer cannot invalidate a confirmed commit.
          }
        }
        return next;
      },
    };
  });
}
