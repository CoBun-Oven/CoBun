import { existsSync, lstatSync } from "node:fs";
import { resolve, dirname, relative, join, sep, isAbsolute } from "node:path";

const EXCLUDED_TOP_LEVEL = new Set([
  "command-owners",
  ".backup-restore.sqlite",
  ".backup-restore.sqlite-journal",
  "autocomplete.json",
  "bm25_store.json",
  "branches",
  "cache-slabs",
  "config.yaml",
  "embedding_cache.json",
  "evaluations",
  "exports",
  "master.key",
  "provider-benchmarks.json",
  "provider-capabilities.json",
  "secrets.json",
  "secrets.lock",
  "state.json",
  "symbols.json",
  "index-generations",
  "index-current",
  "vector_store.json",
]);

export function assertRestoreDestinationSafe(
  cobunRoot: string,
  destination: string,
  bundlePath: string,
): void {
  assertDirectoryChainHasNoSymlink(cobunRoot, dirname(destination));
  let current = resolve(cobunRoot);
  const parent = dirname(destination);
  for (const part of relative(current, parent).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (existsSync(current) && !lstatSync(current).isDirectory()) {
      throw new Error(
        `Backup restore parent is not a directory for ${bundlePath}: ${current}`,
      );
    }
  }
  const status = lstatSync(destination, { throwIfNoEntry: false });
  if (status) {
    if (status.isSymbolicLink() || !status.isFile()) {
      throw new Error(
        `Backup restore target must be a regular, non-symlink file: ${bundlePath}`,
      );
    }
  }
}

export function isExcludedBackupPath(filePath: string): boolean {
  const normalized = filePath.toLowerCase();
  const segments = normalized.split("/");
  const topLevel = segments[0].replace(/\.bak$/, "");
  return EXCLUDED_TOP_LEVEL.has(topLevel) || topLevel.startsWith(".restore-")
    || /^index-(?:writer|embeddings)\.sqlite(?:-(?:journal|wal|shm))?$/.test(topLevel)
    || segments.includes(".ownership")
    || /(?:^|\/)turns\/writer\.sqlite(?:-(?:journal|wal|shm))?$/.test(normalized)
    || /^workflow-runs\/(?:owner\.sqlite(?:-journal)?|owner\.json|recovery\.lock)$/.test(
      normalized,
    );
}

export function resolveBackupDestination(root: string, filePath: string): string {
  const normalized = normalizeBundlePath(filePath);
  if (!normalized || normalized !== filePath) {
    throw new Error(`Unsafe backup path: ${filePath}`);
  }
  const destination = resolve(root, ...normalized.split("/"));
  const prefix = `${resolve(root)}${sep}`;
  if (!destination.startsWith(prefix)) {
    throw new Error(`Backup path escapes the project: ${filePath}`);
  }
  return destination;
}

/** Compare portable archive names across volumes with different Unicode and case rules. */
export function portableBackupPathKey(path: string): string {
  return path.normalize("NFC").toLowerCase().normalize("NFC");
}

export function normalizeBundlePath(filePath: string): string | undefined {
  const normalized = filePath.replaceAll("\\", "/");
  if (
    !normalized
    || normalized.startsWith("/")
    || isAbsolute(normalized)
    || normalized.split("/").some((part) =>
      !part || /[<>:"|?*\u0000-\u001f]/u.test(part) || /[. ]$/.test(part)
      || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)
    )
  ) {
    return undefined;
  }
  return normalized;
}

export function assertDirectoryChainHasNoSymlink(root: string, target: string): void {
  const absoluteRoot = resolve(root);
  const absoluteTarget = resolve(target);
  const relativeTarget = relative(absoluteRoot, absoluteTarget);
  if (
    relativeTarget === ".." || relativeTarget.startsWith(`..${sep}`) || isAbsolute(relativeTarget)
  ) {
    throw new Error("Backup restore directory escapes the project.");
  }
  let current = absoluteRoot;
  if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Refusing to access project data through symbolic link: ${current}`);
  }
  for (const part of relativeTarget.split(sep).filter(Boolean)) {
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Refusing to access project data through symbolic link: ${current}`);
    }
  }
}

export function backupFileVersion(path: string): string | undefined {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && fileVersion(stat);
}

export function fileVersion(stat: import("node:fs").BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const active = new RegExp("^\\.restore-v2-" + uuid + "$");
const finished = new RegExp("^\\.restore-finished-" + uuid + "$");
const legacy = new RegExp("^\\.restore-\\d+-" + uuid + "$");

/** Identify reserved transaction directories at the root of a project's data. */
export function restoreDirectoryKind(name: string): "active" | "finished" | "legacy" | undefined {
  if (active.test(name)) return "active";
  if (finished.test(name)) return "finished";
  if (legacy.test(name)) return "legacy";
}
