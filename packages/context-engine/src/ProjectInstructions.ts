import { lstatSync, readdirSync } from "fs";
import { homedir } from "os";
import { dirname, join, relative, resolve } from "path";
import {
  readBoundedRegularFile,
  resolveSafePath,
  truncateTextToTokenBudget,
} from "@cobun-oven/shared";

/** Maximum combined bytes that may enter one model context pack. */
export const PROJECT_INSTRUCTIONS_MAX_BYTES = 1024 * 1024;

/** Modular rules directories loaded deterministically alongside root instructions. */
export const MODULAR_RULES_DIRECTORIES = [
  ".cobun/rules",
  ".agents/rules",
  ".claude/rules",
] as const;

const MODULAR_RULES_MAX_DEPTH = 3;
const MODULAR_RULES_MAX_FILES = 64;

export interface ProjectInstructionsOptions {
  /** Include ~/.cobun/COBUN.md and ~/.cobun/AGENTS.md when present (default: true). */
  includeUserGlobal?: boolean;
  /** Override user home directory for deterministic testing. */
  userHomeDir?: string;
  /** Workspace instruction files and the README fallback must respect automatic read exclusions. */
  allowWorkspaceSource?: (path: string) => boolean;
  /** Additional inline rules (such as CLI --rules flags). */
  extraRules?: readonly string[];
}

/**
 * Ordered instruction conventions understood by CoBun.
 *
 * CoBun-specific guidance is listed first, followed by compatible agent
 * conventions. Keeping the order explicit makes the resulting prompt
 * deterministic when a workspace contains more than one instruction file.
 */
export const PROJECT_INSTRUCTION_CANDIDATES = [
  "COBUN.md",
  ".agents/AGENTS.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".helix/instructions.md",
  "RUNE.md",
  ".cursorrules",
  ".copilotrules",
] as const;

const SCOPED_INSTRUCTION_CANDIDATES = [
  "COBUN.md",
  ".agents/AGENTS.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".helix/instructions.md",
  "RUNE.md",
  ".cursorrules",
  ".copilotrules",
] as const;

const INSTRUCTION_FILE_MAX_BYTES = PROJECT_INSTRUCTIONS_MAX_BYTES;

/**
 * Load bounded, labeled workspace guidance without following instruction
 * symlinks. Relevant files may opt into nested instruction scopes, which are
 * ordered after root guidance so the nearest module can refine its rules.
 */
export function loadProjectInstructions(
  cwd: string,
  relevantFiles: readonly string[] = [],
  options: ProjectInstructionsOptions = {},
): string {
  const specialized = readInstructionSources(cwd, [
    ...PROJECT_INSTRUCTION_CANDIDATES,
    ...discoverScopedInstructionPaths(cwd, relevantFiles),
  ], options.allowWorkspaceSource);
  const modular = readModularRuleSources(cwd, relevantFiles);
  const workspaceSources = [...specialized, ...modular];
  const baseWorkspaceSources = workspaceSources.length > 0
    ? workspaceSources
    : readInstructionSources(cwd, ["README.md"], options.allowWorkspaceSource);

  const userSources = readUserGlobalInstructions(options);
  const extraSources = buildExtraRuleSources(options.extraRules);
  const combined = enforceCombinedByteBudget([
    ...userSources,
    ...baseWorkspaceSources,
    ...extraSources,
  ]);
  return renderInstructionSources(combined);
}

function discoverScopedInstructionPaths(
  cwd: string,
  relevantFiles: readonly string[],
): string[] {
  const root = resolve(cwd);
  const discovered = new Set<string>();
  for (const file of relevantFiles) {
    let target: string;
    try {
      target = resolveSafePath(cwd, file);
    } catch {
      continue;
    }
    let directory = dirname(target);
    const ancestors: string[] = [];
    while (true) {
      ancestors.push(directory);
      if (directory === root) break;
      const parent = dirname(directory);
      if (parent === directory || !isWithin(root, parent)) break;
      directory = parent;
    }
    for (const ancestor of ancestors.reverse()) {
      const relativeDirectory = relative(root, ancestor).replace(/\\/g, "/");
      for (const candidate of SCOPED_INSTRUCTION_CANDIDATES) {
        discovered.add(
          relativeDirectory ? `${relativeDirectory}/${candidate}` : candidate,
        );
      }
    }
  }
  return [...discovered].sort((left, right) => {
    const leftDepth = left.split("/").length;
    const rightDepth = right.split("/").length;
    return leftDepth - rightDepth || left.localeCompare(right);
  });
}

function isWithin(root: string, target: string): boolean {
  const relativePath = relative(resolve(root), resolve(target));
  return (
    relativePath === ""
    || (!relativePath.startsWith("..") && !relativePath.includes("/.."))
  );
}

function readInstructionSources(
  cwd: string,
  candidates: readonly string[],
  permitted?: (path: string) => boolean,
): Array<{ path: string; content: string }> {
  const sources: Array<{ path: string; content: string }> = [];
  const seen = new Set<string>();
  let remainingBytes = PROJECT_INSTRUCTIONS_MAX_BYTES;

  for (const relativePath of candidates) {
    if (remainingBytes <= 0) break;
    const normalized = relativePath.replace(/\\/g, "/").toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    try {
      if (permitted && !permitted(relativePath)) continue;
      const path = resolveSafePath(cwd, relativePath);
      const content = readBoundedRegularFile(
        path,
        Math.min(INSTRUCTION_FILE_MAX_BYTES, remainingBytes),
      );
      if (content === undefined || content.trim().length === 0) continue;
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > remainingBytes) continue;
      sources.push({ path: relativePath, content });
      remainingBytes -= bytes;
    } catch {
      // Missing, oversized, or non-regular instruction files are ignored. A
      // malformed optional convention must never prevent an agent turn.
    }
  }
  return sources;
}

function renderInstructionSources(
  sources: Array<{ path: string; content: string }>,
): string {
  if (sources.length === 0) return "";
  const rendered = sources
    .map(({ path, content }) => {
      const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      return `## CoBun instruction source: ${path}\n${normalized.trim()}`;
    })
    .join("\n\n");
  // Headers are tiny, but the final guard keeps future convention additions
  // bounded even if a caller changes the source list without noticing.
  return truncateTextToTokenBudget(
    rendered,
    Math.ceil(PROJECT_INSTRUCTIONS_MAX_BYTES / 4),
  );
}

function readUserGlobalInstructions(
  options: ProjectInstructionsOptions,
): Array<{ path: string; content: string }> {
  if (
    options.includeUserGlobal === false
    || (options.userHomeDir === undefined && process.env.COBUN_IGNORE_USER_INSTRUCTIONS === "1")
  ) {
    return [];
  }
  let home: string;
  try {
    home = options.userHomeDir ?? homedir();
  } catch {
    return [];
  }
  if (!home) return [];
  const results: Array<{ path: string; content: string }> = [];
  for (const name of ["COBUN.md", "AGENTS.md"] as const) {
    const filePath = join(home, ".cobun", name);
    try {
      const content = readBoundedRegularFile(filePath, INSTRUCTION_FILE_MAX_BYTES);
      if (content && content.trim().length > 0) {
        results.push({ path: `user:~/.cobun/${name}`, content });
      }
    } catch {
      // Missing or symlinked user-global instruction files are ignored safely.
    }
  }
  return results;
}

function readModularRuleSources(
  cwd: string,
  relevantFiles: readonly string[],
): Array<{ path: string; content: string }> {
  const normalizedRelevant = relevantFiles.map((file) =>
    file.replace(/\\/g, "/").replace(/^\.\//, "")
  );
  const discovered: string[] = [];
  for (const dir of MODULAR_RULES_DIRECTORIES) {
    if (discovered.length >= MODULAR_RULES_MAX_FILES) break;
    collectMarkdownRules(
      cwd,
      join(cwd, ...dir.split("/")),
      dir,
      0,
      discovered,
    );
  }

  const results: Array<{ path: string; content: string }> = [];
  for (const relativePath of discovered) {
    try {
      const fullPath = resolveSafePath(cwd, relativePath);
      const raw = readBoundedRegularFile(fullPath, INSTRUCTION_FILE_MAX_BYTES);
      if (!raw || raw.trim().length === 0) continue;
      const parsed = parseRuleFrontmatter(raw);
      if (parsed.body.trim().length === 0) continue;
      if (parsed.globs.length > 0) {
        const matched = normalizedRelevant.some((file) =>
          parsed.globs.some((pattern) => ruleGlobMatches(pattern, file))
        );
        if (!matched) continue;
      }
      results.push({ path: relativePath, content: parsed.body });
    } catch {
      // Ignore unreadable or non-regular rule files.
    }
  }
  return results;
}

function collectMarkdownRules(
  workspaceRoot: string,
  dirPath: string,
  relPrefix: string,
  depth: number,
  out: string[],
): void {
  if (depth > MODULAR_RULES_MAX_DEPTH || out.length >= MODULAR_RULES_MAX_FILES) {
    return;
  }
  let stat;
  try {
    stat = lstatSync(resolveSafePath(workspaceRoot, dirPath));
  } catch {
    return;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return;

  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  } catch {
    return;
  }

  for (const entry of entries) {
    if (out.length >= MODULAR_RULES_MAX_FILES) break;
    if (entry.isSymbolicLink()) continue;
    const relPath = `${relPrefix}/${entry.name}`;
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectMarkdownRules(workspaceRoot, fullPath, relPath, depth + 1, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      try {
        resolveSafePath(workspaceRoot, relPath);
        out.push(relPath);
      } catch {
        // Ignore files escaping workspace boundaries.
      }
    }
  }
}

function parseRuleFrontmatter(raw: string): { globs: string[]; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { globs: [], body: normalized };
  }
  const endMarker = normalized.indexOf("\n---\n", 4);
  const endOnly = normalized.indexOf("\n---", 4);
  const closeIndex = endMarker !== -1 ? endMarker : endOnly;
  if (closeIndex === -1) return { globs: [], body: normalized };

  const header = normalized.slice(4, closeIndex);
  const body = normalized.slice(
    closeIndex + (endMarker !== -1 ? 5 : 4),
  );
  const globs: string[] = [];
  const headerLines = header.split("\n");
  for (let i = 0; i < headerLines.length; i++) {
    const line = headerLines[i] ?? "";
    const match = /^(paths|globs)\s*:\s*(.*)$/i.exec(line.trim());
    if (!match) continue;
    const inlineValue = (match[2] ?? "").trim();
    if (inlineValue.startsWith("[") && inlineValue.endsWith("]")) {
      for (const token of inlineValue.slice(1, -1).split(",")) {
        const clean = stripQuotes(token.trim());
        if (clean) globs.push(clean);
      }
    } else if (inlineValue.length > 0) {
      const clean = stripQuotes(inlineValue);
      if (clean) globs.push(clean);
    } else {
      for (let j = i + 1; j < headerLines.length; j++) {
        const nextLine = (headerLines[j] ?? "").trim();
        if (!nextLine.startsWith("- ")) break;
        const clean = stripQuotes(nextLine.slice(2).trim());
        if (clean) globs.push(clean);
        i = j;
      }
    }
  }
  return { globs, body };
}

function stripQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"'))
    || (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function ruleGlobMatches(pattern: string, filePath: string): boolean {
  const normPattern = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  let source = "^";
  for (let i = 0; i < normPattern.length; i++) {
    const char = normPattern[i]!;
    if (char === "*" && normPattern[i + 1] === "*") {
      if (normPattern[i + 2] === "/") {
        source += "(?:.*/)?";
        i += 2;
      } else {
        source += ".*";
        i += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
    }
  }
  source += "$";
  return new RegExp(source, "u").test(filePath);
}

function buildExtraRuleSources(
  extraRules: readonly string[] | undefined,
): Array<{ path: string; content: string }> {
  if (!extraRules || extraRules.length === 0) return [];
  const results: Array<{ path: string; content: string }> = [];
  extraRules.forEach((rule, index) => {
    const trimmed = rule.trim();
    if (trimmed) {
      results.push({ path: `cli-rule-#${index + 1}`, content: trimmed });
    }
  });
  return results;
}

function enforceCombinedByteBudget(
  sources: Array<{ path: string; content: string }>,
): Array<{ path: string; content: string }> {
  const kept: Array<{ path: string; content: string }> = [];
  let remainingBytes = PROJECT_INSTRUCTIONS_MAX_BYTES;
  for (const source of sources) {
    const bytes = Buffer.byteLength(source.content, "utf8");
    if (bytes <= remainingBytes) {
      kept.push(source);
      remainingBytes -= bytes;
    }
  }
  return kept;
}
