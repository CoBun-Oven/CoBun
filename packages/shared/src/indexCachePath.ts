import { existsSync } from "node:fs";
import { join } from "node:path";
import { getGitBranch, resolveSafePath } from "./paths.js";
import { readBoundedRegularFile } from "./privateStorage.js";

/** Storage root shared by the indexer and branch-aware symbol readers. */
export function indexCacheRoot(cwd: string): string {
  const branch = getGitBranch(cwd);
  return resolveSafePath(cwd, branch ? join(".cobun", "branches", branch) : ".cobun");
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
  return resolveSafePath(cwd, join(publishedIndexDirectory(indexCacheRoot(cwd)), "symbols.json"));
}
