import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs, type Stats } from "node:fs";
import { ConfigLoader } from "@cobun-oven/config";
import {
  compileProtectedPaths,
  findMatchingPaths,
  HIDDEN_CHILD_PROCESS_OPTIONS,
  resolveSafePath,
} from "@cobun-oven/shared";
import { INDEXED_SOURCE_GLOB } from "./LanguageParser.js";
import { indexPolicy, type IndexPolicy } from "./IndexPolicy.js";
import { type EmbeddingProfile } from "./EmbeddingProfile.js";
import { MAX_MANIFEST_BYTES, repoMapManifestPaths } from "./RepoMapIndex.js";
import { SYMBOL_INDEX_VERSION } from "./SymbolIndexSnapshot.js";

const STAT_BATCH_SIZE = 32;
const DEFAULT_IGNORES = [
  "node_modules",
  "dist",
  "build",
  ".git",
  "coverage",
  ".next",
  ".turbo",
  "AppData",
  "Local Settings",
  "Downloads",
  "Documents",
  "Pictures",
  "Movies",
  "Videos",
  ".npm",
  ".cargo",
  ".gradle",
  ".rustup",
  ".cobun",
].map(directory => `**/${directory}/**`);

interface ObservedFile {
  path: string;
  stats: Stats;
}

export interface IndexInputs {
  embedding: EmbeddingProfile | null;
  fingerprint: string;
  sources: ObservedFile[];
  manifests: ObservedFile[];
  maxFileBytes: number;
}

async function observeFiles(
  cwd: string,
  paths: readonly string[],
  maxBytes: number,
  signal?: AbortSignal,
): Promise<ObservedFile[]> {
  const observed: ObservedFile[] = [];
  for (let i = 0; i < paths.length; i += STAT_BATCH_SIZE) {
    signal?.throwIfAborted();
    const batch = await Promise.all(
      paths.slice(i, i + STAT_BATCH_SIZE).map(async path => {
        try {
          const stats = await fs.lstat(resolveSafePath(cwd, path));
          return stats.isFile() && stats.size <= maxBytes ? { path, stats } : undefined;
        } catch {
          return undefined;
        }
      }),
    );
    for (const entry of batch) if (entry) observed.push(entry);
  }
  return observed;
}

/** Discover the exact source set and package metadata needed for one lexical generation. */
export async function collectIndexInputs(
  cwd: string,
  signal?: AbortSignal,
  activePolicy?: IndexPolicy,
): Promise<IndexInputs> {
  signal?.throwIfAborted();
  const policy = activePolicy ?? indexPolicy(ConfigLoader.loadSync(cwd));
  const { maxFileBytes, embedding } = policy;
  const [candidates, gitFiles] = await Promise.all([
    findMatchingPaths(INDEXED_SOURCE_GLOB, {
      cwd,
      ignore: Array.from(new Set([...policy.ignore, ...DEFAULT_IGNORES])),
      absolute: false,
    }),
    listGitFiles(cwd, signal),
  ]);
  const protectedPath = compileProtectedPaths(policy.protectedPaths);
  const files = candidates.filter(path => (!gitFiles || gitFiles.has(path)) && !protectedPath(path))
    .sort((left, right) => left.localeCompare(right)).slice(0, policy.maxFiles);
  const sources = await observeFiles(cwd, files, maxFileBytes, signal);
  const manifestPaths = repoMapManifestPaths(sources.map(source => source.path), gitFiles);
  const manifests = await observeFiles(
    cwd,
    manifestPaths.filter(path => !protectedPath(path)),
    MAX_MANIFEST_BYTES,
    signal,
  );
  signal?.throwIfAborted();
  const stamp = ({ path, stats }: ObservedFile) => [
    path,
    stats.dev,
    stats.ino,
    stats.size,
    stats.mtimeMs,
    stats.ctimeMs,
  ];
  const fingerprint = createHash("sha256").update(
    JSON.stringify([
      SYMBOL_INDEX_VERSION,
      embedding?.space ?? null,
      sources.map(stamp),
      manifests.map(stamp),
    ]),
  ).digest("hex");
  return { embedding, fingerprint, sources, manifests, maxFileBytes };
}

function listGitFiles(cwd: string, signal?: AbortSignal): Promise<Set<string> | null> {
  return new Promise(resolve => {
    execFile("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      signal,
    }, (error, stdout) => {
      resolve(error ? null : new Set(stdout.split("\0").filter(Boolean)));
    });
  });
}
