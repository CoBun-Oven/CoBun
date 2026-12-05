import { basename, join } from "path";
import { getGitBranch, resolveSafePath } from "@cobun-oven/shared";

/** Returns a branch-isolated CoBun cache path for the current workspace. */
export function getCoBunCachePath(cwd: string, fileName: string): string {
  if (
    basename(fileName) !== fileName
    || fileName === "."
    || fileName === ".."
  ) {
    throw new Error(`Invalid CoBun cache file name: "${fileName}"`);
  }
  const branchName = getGitBranch(cwd);
  const relativePath = branchName
    ? join(".cobun", "branches", branchName, fileName)
    : join(".cobun", fileName);
  return resolveSafePath(cwd, relativePath);
}
