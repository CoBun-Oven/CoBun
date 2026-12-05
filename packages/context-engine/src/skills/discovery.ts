import { isAbsolute, join, resolve } from "path";
import { homedir } from "os";
import { existsSync, promises as fs } from "fs";
import { fileURLToPath } from "url";
import {
  IGNORED_DIRECTORY_NAMES,
  MAX_SKILL_DIRECTORIES,
  MAX_SKILL_DIRECTORY_DEPTH,
  MAX_SKILL_FILES,
} from "./constants.js";
import type { SkillDiagnostic } from "./types.js";

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/");
}

export function resolveSkillDirectory(cwd: string, directory: string): string {
  if (directory === "@cobun/builtin-skills") {
    return resolveBundledSkillsDirectory();
  }
  if (directory === "~") return homedir();
  if (directory.startsWith("~/") || directory.startsWith("~\\")) {
    return resolve(homedir(), directory.slice(2));
  }
  return isAbsolute(directory)
    ? resolve(directory)
    : resolve(cwd, directory);
}

/** Resolve bundled Skills in both source workspaces and packed CLI layouts. */
function resolveBundledSkillsDirectory(): string {
  const candidates = [
    new URL("../../cli/skills/", import.meta.url),
    new URL("../../../cli/skills/", import.meta.url),
    new URL("../skills/", import.meta.url),
  ].map((candidate) => fileURLToPath(candidate));
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

/**
 * Resolve configured directories against cwd and home, deduplicating on the
 * resolved path so `.cobun/skills` and `~/.cobun/skills` collapse when cwd
 * is the home directory instead of producing duplicate-skill warnings.
 */
export function resolveSkillDirectories(
  cwd: string,
  directories: string[],
): string[] {
  const resolved = new Map<string, string>();
  for (const directory of directories) {
    const path = resolveSkillDirectory(cwd, directory);
    const normalized = normalizePath(path);
    const key = process.platform === "win32" ? normalized.toLowerCase() : normalized;
    if (!resolved.has(key)) resolved.set(key, path);
  }
  return [...resolved.values()];
}

export interface SkillFileSearch {
  files: string[];
  diagnostics: SkillDiagnostic[];
}

/**
 * Breadth-first search for files literally named SKILL.md. Unreadable
 * subdirectories and a hit of the discovery cap are reported instead of
 * silently swallowed; a missing root is normal and stays quiet.
 */
export async function findSkillFiles(root: string, required = false): Promise<SkillFileSearch> {
  const files: string[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  const queue = [{ path: root, depth: 0 }];
  let discoveredDirectories = 1;
  let directoryLimitReported = false;
  let fileLimitReported = false;
  const severity = required ? "error" : "warning";
  while (queue.length > 0) {
    if (files.length >= MAX_SKILL_FILES) {
      if (!fileLimitReported) {
        diagnostics.push({
          path: normalizePath(root),
          severity,
          code: "discovery-limit",
          message:
            `Skill discovery stopped after ${MAX_SKILL_FILES} SKILL.md files; remaining directories were not scanned.`,
        });
      }
      break;
    }
    const current = queue.shift()!;
    const directory = current.path;
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error: unknown) {
      if (required || directory !== root || !isMissing(error)) {
        diagnostics.push({
          path: normalizePath(directory),
          severity,
          code: "unreadable-directory",
          message: `Skill directory could not be read: ${message(error)}`,
        });
      }
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.isDirectory() && !IGNORED_DIRECTORY_NAMES.has(entry.name)) {
        if (
          current.depth >= MAX_SKILL_DIRECTORY_DEPTH
          || discoveredDirectories >= MAX_SKILL_DIRECTORIES
        ) {
          if (!directoryLimitReported) {
            diagnostics.push({
              path: normalizePath(root),
              severity,
              code: "discovery-limit",
              message: current.depth >= MAX_SKILL_DIRECTORY_DEPTH
                ? `Skill discovery does not descend beyond ${MAX_SKILL_DIRECTORY_DEPTH} directory levels.`
                : `Skill discovery stopped queuing directories after ${MAX_SKILL_DIRECTORIES} entries.`,
            });
            directoryLimitReported = true;
          }
          continue;
        }
        queue.push({
          path: join(directory, entry.name),
          depth: current.depth + 1,
        });
        discoveredDirectories += 1;
      } else if (entry.isFile() && entry.name === "SKILL.md") {
        if (files.length < MAX_SKILL_FILES) {
          files.push(join(directory, entry.name));
        } else if (!fileLimitReported) {
          diagnostics.push({
            path: normalizePath(root),
            severity,
            code: "discovery-limit",
            message:
              `Skill discovery stopped after ${MAX_SKILL_FILES} SKILL.md files; additional files were skipped.`,
          });
          fileLimitReported = true;
        }
      }
    }
  }
  if (required && files.length === 0 && diagnostics.length === 0) {
    diagnostics.push({
      path: normalizePath(root),
      severity: "error",
      code: "empty-skill-directory",
      message: "No SKILL.md files were found in the specified directory.",
    });
  }
  return { files, diagnostics };
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === "ENOENT"
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
