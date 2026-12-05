import { lstatSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DATA_DIRECTORY_NAME = ".cobun";
const LEGACY_DATA_DIRECTORY_NAME = ".orbit";

/** Older projects keep their existing directory until the owner renames it. */
export function dataDirectoryName(root: string): string {
  if (lstatSync(resolve(root, DATA_DIRECTORY_NAME), { throwIfNoEntry: false })) {
    return DATA_DIRECTORY_NAME;
  }
  return lstatSync(resolve(root, LEGACY_DATA_DIRECTORY_NAME), { throwIfNoEntry: false })
      ?.isDirectory()
    ? LEGACY_DATA_DIRECTORY_NAME
    : DATA_DIRECTORY_NAME;
}

export function dataPath(root: string, ...segments: string[]): string {
  return join(root, dataDirectoryName(root), ...segments);
}

/** Resolve a built-in data path for the project while preserving custom paths. */
export function dataRelativePath(root: string, path: string): string {
  return path.replace(/^\.(?:cobun|orbit)(?=[\\/]|$)/, () => dataDirectoryName(root));
}

/** Move the per-user directory as a unit so credentials and profiles stay paired. */
export function migrateUserData(home = homedir()): void {
  if (dataDirectoryName(home) !== LEGACY_DATA_DIRECTORY_NAME) return;
  try {
    renameSync(join(home, LEGACY_DATA_DIRECTORY_NAME), join(home, DATA_DIRECTORY_NAME));
  } catch (error) {
    // Another CoBun process may have completed the same move.
    if (dataDirectoryName(home) !== DATA_DIRECTORY_NAME) throw error;
  }
}

export function resolveCobunEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const resolved = { ...env };
  for (const name of Object.keys(env)) {
    if (!name.startsWith("ORBIT_")) continue;
    const replacement = "COBUN_" + name.slice("ORBIT_".length);
    resolved[replacement] ??= env[name];
  }
  return resolved;
}
