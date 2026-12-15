import { workspaceDeadline } from "./WorkspaceDeadline.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, readlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildSanitizedChildEnvironment,
  checkWorkspaceBoundary,
  HIDDEN_CHILD_PROCESS_OPTIONS,
  resolveSafePath,
  stableFileIdentity,
} from "@cobun-oven/shared";

const git = promisify(execFile);
const fallbackExclusions = new Set([".git", ".cobun", "node_modules", "__pycache__"]);
export type VerificationSnapshot = {
  digest: string;
  outputsDigest?: string;
  nonEmptyEdits?: readonly string[];
} | { error: string };

async function walk(root: string, directory: string, paths: Set<string>, signal: AbortSignal) {
  for (const entry of await readdir(resolveSafePath(root, directory), { withFileTypes: true })) {
    signal.throwIfAborted();
    if (fallbackExclusions.has(entry.name)) continue;
    const name = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(root, name, paths, signal);
    else paths.add(name);
  }
}

async function listFiles(root: string, signal: AbortSignal): Promise<Set<string>> {
  try {
    const { stdout } = await git("git", [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ".",
      ":(exclude).cobun",
    ], {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      cwd: root,
      signal,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...buildSanitizedChildEnvironment(), LC_ALL: "C" },
      encoding: "buffer",
    });
    const names = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stdout);
    if (names) return new Set(names.split("\0").filter(Boolean));
    // Git hides an entire workspace if an ancestor repository ignores its directory.
    try {
      await git("git", ["check-ignore", "-q", "."], {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        cwd: root,
        signal,
        env: buildSanitizedChildEnvironment(),
      });
    } catch (error) {
      if ((error as { code?: number }).code === 1) return new Set();
      throw error;
    }
  } catch (error) {
    const failure = error as { code?: string | number; stderr?: Buffer };
    if (
      failure.code !== "ENOENT"
      && !(failure.code === 128 && failure.stderr?.toString().includes("not a git repository"))
    ) throw error;
  }
  const paths = new Set<string>();
  await walk(root, ".", paths, signal);
  return paths;
}

type FileDigest = { identity: string | undefined; digest: string };

async function fingerprintFile(
  file: string,
  stat: BigIntStats,
  previous: FileDigest | undefined,
  signal: AbortSignal,
): Promise<FileDigest> {
  const identity = stableFileIdentity(stat);
  if (identity && previous?.identity === identity) return previous;
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || !opened.isFile())
      throw new Error("File changed while opening");
    const hash = createHash("sha256");
    if (stat.size <= 65536n) {
      const buffer = Buffer.alloc(Number(stat.size));
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead !== buffer.length) throw new Error("File changed while reading");
      hash.update(buffer);
    } else {
      for await (const chunk of handle.createReadStream({ signal, autoClose: false }))
        hash.update(chunk);
    }
    const end = await handle.stat({ bigint: true });
    if (end.ctimeNs !== stat.ctimeNs || end.mtimeNs !== stat.mtimeNs || end.size !== stat.size)
      throw new Error("File changed while reading");
    return { identity, digest: hash.digest("hex") };
  } finally {
    await handle.close();
  }
}

/** Content identity is independent of staging, HEAD and CoBun's own session writes. */
export class VerificationWorkspace {
  private cache = new Map<string, FileDigest>();

  public async capture(
    root: string,
    owned: readonly string[],
    cancellation?: AbortSignal,
    requiredFiles: readonly string[] = [],
    originals?: ReadonlyMap<string, string>,
  ): Promise<VerificationSnapshot> {
    const { signal, dispose } = workspaceDeadline(cancellation);
    try {
      signal.throwIfAborted();
      const paths = await listFiles(root, signal);
      const ownedPaths = new Set<string>();
      const nonEmptyEdits: string[] = [];
      for (const name of owned) {
        const relative = path.relative(root, path.resolve(root, name));
        if (![".git", ".cobun"].includes(relative.split(path.sep)[0])) {
          paths.add(relative);
          ownedPaths.add(relative);
        }
      }
      const entries = new Map<string, string>();
      const next = new Map<string, FileDigest>();
      const pending = [...paths];
      let cursor = 0;
      const read = async () => {
        while (cursor < pending.length) {
          const name = pending[cursor++];
          signal.throwIfAborted();
          const relative = path.relative(root, path.resolve(root, name));
          if (!relative || !checkWorkspaceBoundary(root, path.resolve(root, relative)))
            throw new Error("Invalid verification path");
          const parent = resolveSafePath(root, path.dirname(relative));
          const file = path.join(parent, path.basename(relative));
          const stat = await lstat(file, { bigint: true }).catch(error => {
            if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
          });
          if (!stat) continue;
          if (stat.isSymbolicLink()) {
            entries.set(relative, "link:" + await readlink(file));
            continue;
          }
          if (stat.isDirectory()) {
            // Git lists nested repositories as directory entries. Include their visible files.
            const nested = await listFiles(file, signal);
            for (const child of nested) {
              const entry = path.join(relative, child);
              if (!paths.has(entry)) {
                paths.add(entry);
                pending.push(entry);
              }
            }
            continue;
          }
          if (!stat.isFile()) throw new Error("Unsupported verification input");
          const cached = await fingerprintFile(file, stat, this.cache.get(relative), signal);
          // Only paths already tracked by this run qualify. Plans cannot request extra reads.
          if (stat.size > 0n && ownedPaths.has(relative)) {
            const local = relative.split(path.sep).join("/");
            if (originals?.get(local) !== cached.digest) nonEmptyEdits.push(local);
          }
          if (cached.identity) next.set(relative, cached);
          entries.set(relative, `file:${stat.mode}:${cached.digest}`);
        }
      };
      const completed = await Promise.allSettled(Array.from({ length: 8 }, read));
      const failed = completed.find(result => result.status === "rejected");
      if (failed) throw failed.reason;
      signal.throwIfAborted();
      // Required deliverables can be ignored build outputs. Bind them after the contract
      // has validated their presence and recheck their contents on every use of that result.
      const outputs = createHash("sha256");
      for (const name of [...new Set(requiredFiles)].sort()) {
        signal.throwIfAborted();
        const file = resolveSafePath(root, name, "physical");
        const relative = path.relative(root, file);
        const stat = await lstat(file, { bigint: true });
        if (!stat.isFile()) throw new Error("Missing required output");
        const cached = await fingerprintFile(
          file,
          stat,
          next.get(relative) ?? this.cache.get(relative),
          signal,
        );
        next.set(relative, cached);
        outputs.update(JSON.stringify([name, relative, String(stat.mode), cached.digest])).update(
          "\0",
        );
      }
      signal.throwIfAborted();
      this.cache = next;
      const digest = createHash("sha256").update("cobun-workspace-v1\0");
      for (const entry of [...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        digest.update(JSON.stringify(entry)).update("\0");
      }
      return {
        digest: digest.digest("hex"),
        ...(nonEmptyEdits.length ? { nonEmptyEdits: nonEmptyEdits.sort() } : {}),
        ...(requiredFiles.length ? { outputsDigest: outputs.digest("hex") } : {}),
      };
    } catch {
      return {
        error:
          "CoBun could not read a stable workspace for verification. Rerun verification on the current files.",
      };
    } finally {
      dispose();
    }
  }
}
