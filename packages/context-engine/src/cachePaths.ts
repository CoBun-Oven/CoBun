import { AsyncLocalStorage } from "node:async_hooks";
import { basename, dirname, join, resolve } from "node:path";
import { currentIndexDirectory, indexWorkspaceScope, resolveSafePath } from "@cobun-oven/shared";

const scope = new AsyncLocalStorage<{ cwd: string; directory: string; writable: boolean }>();

/** Pin all index files in this operation to the same directory, including across awaits. */
export function withIndexDirectory<T>(
  cwd: string,
  directory: string,
  run: () => T,
  writable = false,
): T {
  return scope.run({ cwd: resolve(cwd), directory, writable }, run);
}

/** Resolve a cache file against the pinned generation or the latest published snapshot. */
export function getCoBunCachePath(cwd: string, fileName: string): string {
  if (!fileName || basename(fileName) !== fileName || fileName === "." || fileName === "..")
    throw new Error(`Invalid CoBun cache file name: "${fileName}"`);
  const pinned = scope.getStore();
  const dir = pinned?.cwd === resolve(cwd)
    ? pinned.directory
    : currentIndexDirectory(indexWorkspaceScope(cwd));
  return resolveSafePath(cwd, join(dir, fileName));
}

/** Only the publisher may mutate a managed snapshot. Standalone flat stores remain writable. */
export function assertWritableIndexFile(cwd: string, file: string): void {
  const pinned = scope.getStore();
  if (
    pinned?.cwd === resolve(cwd) && resolve(pinned.directory) === resolve(dirname(file))
    && pinned.writable
  ) return;
  if (
    basename(dirname(dirname(file))) === "index-generations"
    && /^index-[0-9a-f-]{36}$/.test(basename(dirname(file)))
  )
    throw new Error("Published index snapshots are read-only. Refresh through SymbolIndexer.");
}
