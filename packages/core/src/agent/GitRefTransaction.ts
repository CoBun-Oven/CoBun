import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { createInterface } from "node:readline";

const objectId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const publication = z.object({
  next: objectId,
  parent: objectId.optional(),
  base: objectId,
  oldPaths: objectId,
  newPaths: objectId,
  branch: z.string().startsWith("refs/").optional(),
  subject: z.string().max(4096),
  pathspecs: z.array(z.string().regex(/^:\(top,literal\)[^\0]+$/u)).min(1),
}).strict();
export type GitPublication = z.infer<typeof publication>;

const readGit = (cwd: string, env: NodeJS.ProcessEnv, args: string[]) =>
  execFileSync("git", ["--no-optional-locks", ...args], {
    windowsHide: true,
    cwd,
    env,
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

/** Check selections against the real index both before preview and under the HEAD lock. */
export function assertCommitIndexAvailable(
  cwd: string,
  env: NodeJS.ProcessEnv,
  base: string,
  pathspecs: string[],
): void {
  if (
    readGit(cwd, env, [
      "diff",
      "--cached",
      "--ita-visible-in-index",
      "--no-renames",
      "--name-only",
      "-z",
      base,
      "--",
      ...pathspecs,
    ]).length
  ) {
    throw new Error("Auto-commit stopped because user-staged changes overlap CoBun files.");
  }
  const gitDir = readGit(cwd, env, ["rev-parse", "--absolute-git-dir"]).toString().replace(
    /\n$/,
    "",
  );
  if (
    ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"]
      .some(name => existsSync(join(gitDir, name)))
    || readGit(cwd, env, ["ls-files", "--unmerged", "-z", "--", ":(top)**"]).length
  ) {
    throw new Error("Finish the in-progress Git operation before auto-committing.");
  }
}

/** Hold Git's HEAD and branch locks while advancing the index to a prepared commit. */
async function publishGitCommit(
  cwd: string,
  env: NodeJS.ProcessEnv,
  input: unknown,
): Promise<string> {
  const { next, parent, subject, branch, base, pathspecs, oldPaths, newPaths } = publication.parse(
    input,
  );
  const child = spawn("git", ["update-ref", "-m", `commit: ${subject}`, "--stdin"], {
    windowsHide: true,
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 120_000,
  });
  let detail = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    detail = (detail + text).slice(-4096);
  });
  // A rejected prepare may close stdin before our queued write is delivered.
  child.stdin.on("error", () => {});
  const finished = new Promise<boolean>(resolve => {
    child.once("error", error => {
      detail = error.message;
      resolve(false);
    });
    child.once("close", code => resolve(code === 0));
  });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = output[Symbol.asyncIterator]();
  let indexed = false;
  try {
    child.stdin.write(
      `start\nupdate HEAD ${next} ${parent ?? "0".repeat(next.length)}\nprepare\n`,
    );
    if (
      (await replies.next()).value !== "start: ok" || (await replies.next()).value !== "prepare: ok"
    ) {
      throw new Error("Git could not reserve the original HEAD");
    }
    // Read the branch identity while Git holds HEAD, including for an unborn branch.
    let actualBranch: string | undefined;
    try {
      actualBranch = readGit(cwd, env, ["symbolic-ref", "-q", "HEAD"]).toString().replace(
        /\n$/,
        "",
      );
    } catch (error) {
      if ((error as { status?: number }).status !== 1) throw error;
    }
    if (actualBranch !== branch)
      throw new Error("The active Git branch changed before auto-commit.");
    assertCommitIndexAvailable(cwd, env, base, pathspecs);
    readGit(cwd, env, ["read-tree", "-i", "-m", oldPaths, newPaths]);
    indexed = true;
    child.stdin.end("commit\n");
    if ((await replies.next()).value !== "commit: ok" || !await finished) {
      throw new Error("Git could not confirm publication of the commit");
    }
    return next;
  } catch (error) {
    // An explicit transaction automatically aborts on EOF before commit.
    child.stdin.end();
    await finished;
    const message = error instanceof Error ? error.message : String(error);
    const recovery = indexed ? " Inspect HEAD and the staged task changes before retrying." : "";
    throw new Error(message + (detail.trim() ? `: ${detail.trim()}` : "") + recovery);
  }
}

/** Match Git's post-commit notification semantics without exposing user staging to the hook. */
function notifyPostCommit(cwd: string, env: NodeJS.ProcessEnv, commit: string): void {
  const gitDir = readGit(cwd, env, ["rev-parse", "--absolute-git-dir"]).toString().replace(
    /\n$/,
    "",
  );
  const directory = mkdtempSync(join(gitDir, "cobun-post-commit-"));
  try {
    const isolated = { ...env, GIT_INDEX_FILE: join(directory, "index") };
    readGit(cwd, isolated, ["read-tree", commit]);
    readGit(cwd, isolated, ["hook", "run", "--ignore-missing", "post-commit"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function writeReply(fd: number, message: string): void {
  try {
    writeSync(fd, message);
  } catch (error) {
    // The agent may have exited after handing the transaction to this process.
    if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error;
  }
}

async function runFromStdin(): Promise<void> {
  try {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 8 * 1024 * 1024) throw new Error("The Git publication request is too large.");
      chunks.push(buffer);
    }
    const confirmed = await publishGitCommit(
      process.cwd(),
      process.env,
      JSON.parse(Buffer.concat(chunks).toString()),
    );
    try {
      notifyPostCommit(process.cwd(), process.env, confirmed);
    } catch (error) {
      writeReply(
        2,
        "Commit created, but the post-commit notification failed: "
          + (error instanceof Error ? error.message : String(error)).slice(0, 2000) + "\n",
      );
    }
    writeReply(1, confirmed + "\n");
  } catch (error) {
    writeReply(
      2,
      (error instanceof Error ? error.message : "Git publication failed.") + "\n",
    );
    process.exitCode = 1;
  }
}

// Importing core must never consume the application's stdin.
const entry = basename(fileURLToPath(import.meta.url));
if (
  (entry === "GitRefTransaction.ts" || entry === "gitCommitPublisher.mjs")
  && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void runFromStdin();
}
