import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync, type BigIntStats } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { HIDDEN_CHILD_PROCESS_OPTIONS } from "./childProcess.js";
import { resolveSafePath } from "./paths.js";
import { readBoundedRegularFile } from "./privateStorage.js";

/** One file ceiling for configuration, publication and all persisted index readers. */
export const MAX_INDEXED_FILES = 100_000;

export interface IndexWorkspaceScope {
  root: string;
  checkout: string;
  git: boolean;
}

// Linked worktrees need Git to resolve their gitfile. HEAD itself is always read live.
const gitDirectories = new Map<string, { version: string; directory: string }>();
const reftableHeads = new Map<string, { version: string; head: string }>();
const MAX_GIT_METADATA_CACHE = 16;

function readGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 1000,
    maxBuffer: 8192,
  }).trim();
}

function findGitMarker(cwd: string): { marker: string; stat: BigIntStats } | undefined {
  for (let directory = realpathSync.native(cwd);; directory = dirname(directory)) {
    const marker = join(directory, ".git");
    const stat = lstatSync(marker, { bigint: true, throwIfNoEntry: false });
    if (stat) return { marker, stat };
    if (directory === dirname(directory)) return;
  }
}

function resolveGitDirectory(marker: string, stat: BigIntStats): string {
  if (stat.isDirectory()) return marker;
  const version = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs].join(":");
  const cached = gitDirectories.get(marker);
  if (stat.isFile() && cached?.version === version) return cached.directory;
  const directory = readGit(dirname(marker), ["rev-parse", "--absolute-git-dir"]);
  if (!isAbsolute(directory)) throw Error("Git worktree directory is unavailable.");
  if (stat.isFile()) {
    gitDirectories.set(marker, { version, directory });
    if (gitDirectories.size > MAX_GIT_METADATA_CACHE)
      gitDirectories.delete(gitDirectories.keys().next().value!);
  }
  return directory;
}

function gitFileVersion(stat: BigIntStats | undefined): string | undefined {
  return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function commonGitDirectory(gitDirectory: string): string {
  const common = readBoundedRegularFile(join(gitDirectory, "commondir"), 8192)?.trim();
  return common ? resolve(gitDirectory, common) : gitDirectory;
}

function branchRevision(gitDirectory: string, head: string): Array<string | undefined> {
  if (!head.startsWith("ref: ")) return [];
  // Linked worktrees have separate HEAD reflogs, and share the branch refs.
  const commonDirectory = commonGitDirectory(gitDirectory);
  const version = (path: string) =>
    gitFileVersion(
      lstatSync(resolveSafePath(commonDirectory, path), { bigint: true, throwIfNoEntry: false }),
    );
  const branch = version(head.slice(5));
  const headLog = gitFileVersion(
    lstatSync(join(gitDirectory, "logs", "HEAD"), { bigint: true, throwIfNoEntry: false }),
  );
  return branch
    ? [branch, headLog]
    : [version("packed-refs"), headLog];
}

function readReftableHead(cwd: string, gitDirectory: string) {
  const commonDirectory = commonGitDirectory(gitDirectory);
  const tableVersion = () =>
    JSON.stringify(
      [gitDirectory, commonDirectory].map(directory =>
        gitFileVersion(lstatSync(join(directory, "reftable", "tables.list"), {
          bigint: true,
          throwIfNoEntry: false,
        }))
      ),
    );
  const version = tableVersion();
  const cached = reftableHeads.get(gitDirectory);
  if (cached?.version === version) return cached;
  let head: string;
  try {
    head = "ref: " + readGit(cwd, ["symbolic-ref", "--quiet", "HEAD"]);
  } catch (error) {
    if ((error as { status?: number }).status !== 1) throw error;
    head = readGit(cwd, ["rev-parse", "--verify", "HEAD"]);
  }
  if (version !== tableVersion()) throw Error("Git checkout changed while reading the ref table.");
  const observation = { version, head };
  reftableHeads.set(gitDirectory, observation);
  if (reftableHeads.size > MAX_GIT_METADATA_CACHE)
    reftableHeads.delete(reftableHeads.keys().next().value!);
  return observation;
}

/** Discover the owning Git checkout while storing the index in the requested workspace. */
export function indexWorkspaceScope(cwd: string): IndexWorkspaceScope {
  const git = findGitMarker(cwd);
  if (!git) {
    const root = resolveSafePath(cwd, ".cobun");
    return { root, checkout: root, git: false };
  }
  const gitDirectory = resolveGitDirectory(git.marker, git.stat);
  const headFile = join(gitDirectory, "HEAD");
  const before = gitFileVersion(lstatSync(headFile, { bigint: true }));
  const diskHead = readBoundedRegularFile(headFile, 8192)?.trim();
  if (!diskHead) throw Error("Git checkout is unavailable.");
  const reftable = diskHead === "ref: refs/heads/.invalid"
    ? readReftableHead(cwd, gitDirectory)
    : undefined;
  const head = reftable?.head ?? diskHead;
  const revision = reftable ? [reftable.version] : branchRevision(gitDirectory, head);
  if (before !== gitFileVersion(lstatSync(headFile, { bigint: true })))
    throw Error("Git checkout changed while reading HEAD.");
  const ref = createHash("sha256").update(head).digest("hex");
  const root = resolveSafePath(cwd, join(".cobun", "branches", ".refs", ref));
  return {
    root,
    checkout: createHash("sha256").update(JSON.stringify([root, before, revision])).digest("hex"),
    git: true,
  };
}

/** Storage root shared by the indexer and branch-aware symbol readers. */
export function indexCacheRoot(cwd: string): string {
  return indexWorkspaceScope(cwd).root;
}

/** Resolve one complete published index, falling back to the original layout before migration. */
export function publishedIndexDirectory(root: string): string {
  if (!existsSync(root)) return root;
  const name = readBoundedRegularFile(resolveSafePath(root, "index-current"), 80)?.trim();
  if (name === undefined) return root;
  if (!/^index-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(name))
    return root;
  return resolveSafePath(root, join("index-generations", name));
}

/** Locate symbols for command and editor consumers without importing the indexer. */
export function publishedSymbolsPath(cwd: string): string {
  return symbolPath(cwd, indexWorkspaceScope(cwd));
}

export const INDEX_CHECKOUT_FILE = "git-checkout";

/** Identify the checked-out revision served by a managed generation. Flat indexes remain readable. */
export function indexMatchesCheckout(scope: IndexWorkspaceScope, directory: string): boolean {
  return !scope.git || directory === scope.root
    || readBoundedRegularFile(join(directory, INDEX_CHECKOUT_FILE), 64) === scope.checkout;
}

/** Resolve the published generation for readers, rejecting a Git generation awaiting refresh. */
export function currentIndexDirectory(scope: IndexWorkspaceScope): string {
  const directory = publishedIndexDirectory(scope.root);
  if (!indexMatchesCheckout(scope, directory))
    throw Error("Workspace index belongs to a previous checkout. Retry after it refreshes.");
  return directory;
}

function symbolPath(cwd: string, scope: IndexWorkspaceScope): string {
  return resolveSafePath(cwd, join(currentIndexDirectory(scope), "symbols.json"));
}

/** Pin an index read and fence its result across asynchronous workspace reads. */
export function pinPublishedSymbols(cwd: string): { path: string; assertCurrentCheckout(): void } {
  const scope = indexWorkspaceScope(cwd);
  return {
    path: symbolPath(cwd, scope),
    assertCurrentCheckout() {
      if (indexWorkspaceScope(cwd).checkout !== scope.checkout)
        throw Error("Workspace checkout changed during the index read. Retry the request.");
    },
  };
}
