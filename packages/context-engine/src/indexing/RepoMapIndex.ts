import { promises as fs } from "node:fs";
import { posix } from "node:path";
import {
  MAX_INDEXED_FILES,
  readBoundedRegularFileAsync,
  resolveSafePath,
} from "@cobun-oven/shared";
import { z } from "zod";
import { rankProjectFiles } from "./ImportGraph.js";

export const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_REPO_MAP_ENTRIES = 10_000;
const PathSchema = z.string().min(1).max(4096);
const ManifestSchema = z.object({ name: z.string().min(1).max(4096).optional() });
const ManifestStampSchema = z.object({
  mtime: z.number().finite(),
  ctime: z.number().finite(),
  size: z.number().int().nonnegative(),
  name: ManifestSchema.shape.name,
});

export const RepoMapIndexSchema = z.object({
  manifests: z.record(PathSchema, ManifestStampSchema).refine(
    manifests => Object.keys(manifests).length <= MAX_REPO_MAP_ENTRIES,
  ),
  order: z.array(PathSchema).max(MAX_INDEXED_FILES),
});

type RepoMapIndex = z.infer<typeof RepoMapIndexSchema>;

/** Identify package manifests that can affect imports from the indexed files. */
export function repoMapManifestPaths(
  files: Iterable<string>,
  gitFiles?: ReadonlySet<string> | null,
): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const file of files) {
    let directory = posix.dirname(file);
    while (!seen.has(directory)) {
      seen.add(directory);
      const manifest = posix.join(directory, "package.json");
      if (!gitFiles || gitFiles.has(manifest)) paths.push(manifest);
      directory = posix.dirname(directory);
    }
  }
  return paths.sort();
}

/** Reuse an import ranking until its source graph or package names change. */
export async function refreshRepoMapIndex(
  cwd: string,
  files: Readonly<Record<string, { imports?: readonly string[] }>>,
  options: {
    previous?: RepoMapIndex;
    graphChanged?: boolean;
    manifestPaths?: readonly string[];
    signal?: AbortSignal;
  } = {},
): Promise<RepoMapIndex> {
  const { previous, graphChanged, signal } = options;
  const manifestPaths = options.manifestPaths ?? repoMapManifestPaths(Object.keys(files));

  const manifests: RepoMapIndex["manifests"] = Object.create(null);
  const packageMap: Record<string, string> = Object.create(null);
  let manifestCount = 0;
  let stampsChanged = false;
  let packageNamesChanged = false;
  for (const path of manifestPaths) {
    signal?.throwIfAborted();
    if (manifestCount >= MAX_REPO_MAP_ENTRIES) break;
    const cached = previous?.manifests[path];
    const manifest = await readManifest(cwd, path, cached);
    if (manifest !== cached) stampsChanged = true;
    if (manifest?.name !== cached?.name) packageNamesChanged = true;
    if (!manifest) continue;
    manifests[path] = manifest;
    manifestCount++;
    if (manifest.name) packageMap[manifest.name] = posix.dirname(path);
  }
  for (const [path, cached] of Object.entries(previous?.manifests ?? {})) {
    if (Object.hasOwn(manifests, path)) continue;
    stampsChanged = true;
    if (cached.name) packageNamesChanged = true;
  }

  const reuseOrder = previous && !graphChanged && !packageNamesChanged
    && previous.order.length === Object.keys(files).length
    && new Set(previous.order).size === previous.order.length
    && previous.order.every(path => Object.hasOwn(files, path));
  if (reuseOrder && !stampsChanged) return previous;
  return { manifests, order: reuseOrder ? previous.order : rankProjectFiles(files, packageMap) };
}

async function readManifest(
  cwd: string,
  path: string,
  cached?: z.infer<typeof ManifestStampSchema>,
): Promise<z.infer<typeof ManifestStampSchema> | undefined> {
  try {
    const absolutePath = resolveSafePath(cwd, path);
    const stat = await fs.stat(absolutePath);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) return undefined;
    const stamp = { mtime: stat.mtimeMs, ctime: stat.ctimeMs, size: stat.size };
    if (cached?.mtime === stamp.mtime && cached.ctime === stamp.ctime && cached.size === stamp.size)
      return cached;
    const raw = await readBoundedRegularFileAsync(absolutePath, MAX_MANIFEST_BYTES);
    if (raw === undefined) return undefined;
    try {
      const parsed = ManifestSchema.safeParse(JSON.parse(raw));
      return parsed.success ? { ...stamp, name: parsed.data.name } : stamp;
    } catch {
      return stamp;
    }
  } catch {
    return undefined;
  }
}
