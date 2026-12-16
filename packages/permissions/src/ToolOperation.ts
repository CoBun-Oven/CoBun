import type { ToolRisk } from "@cobun-oven/shared";
import { RiskClassifier } from "./RiskClassifier.js";

const readTools = new Set([
  "read_file",
  "list_files",
  "glob",
  "grep",
  "inspect_project",
  "detect_project",
  "search_symbols",
  "find_symbol_references",
  "git_status",
  "git_diff",
  "inspect_document",
]);
const writeTools = new Set([
  "write_file",
  "edit_file",
  "apply_patch",
  "replace_file_content",
  "multi_replace_file_content",
]);

/** Names whose arguments identify workspace mutations, including legacy aliases. */
export function isFileMutationTool(name: string): boolean {
  return writeTools.has(name);
}

/** Use the same path alias order for policy, checkpoints and audit records. */
export function toolTargetPath(input: Record<string, unknown>): string | undefined {
  return firstString(input.path, input.TargetFile, input.filePath, input.file);
}

/** Preserve independent requirements when a name and its declared capability disagree. */
export function classifyOperation(name: string, args: unknown, declared?: ToolRisk) {
  const input = isRecord(args) ? args : {};
  const shell = name === "bash" || name === "run_tests";
  const command = shell ? firstString(input.command) : undefined;
  const media = name === "generate_video" || name === "generate_image";
  const file = media || readTools.has(name) || writeTools.has(name);
  const target = file && toolTargetPath(input);
  const targets = name === "apply_patch"
    ? extractPatchTargetPaths(firstString(input.patch) ?? "")
    : target
    ? [target]
    : [];
  const read = readTools.has(name) || declared === "read";
  const write = media || writeTools.has(name) || declared === "write";
  const execute = shell || name === "git_commit" || declared === "execute";
  const dangerous = name === "git_restore" || declared === "dangerous"
    || (command !== undefined && RiskClassifier.isDangerousCommand(command));
  const network = media || name === "web_search" || name === "web_fetch" || declared === "network"
    || (command !== undefined && RiskClassifier.isNetworkCommand(command));
  const risk: ToolRisk = dangerous ? "dangerous" : network ? "network" : execute
    ? "execute"
    : write
    ? "write"
    : read
    ? "read"
    : "execute";
  return {
    name,
    command,
    targets,
    read,
    write,
    network,
    risk,
    execute: execute || dangerous || risk === "execute",
    planUpdate: name === "update_plan" && (!declared || declared === "write"),
  };
}

export type ToolOperation = ReturnType<typeof classifyOperation>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string");
}

/** Extract candidate target file paths from Codex or unified diff patches. */
export function extractPatchTargetPaths(patch: string): string[] {
  const paths = new Set<string>();
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  for (const line of lines) {
    const codexMatch = /^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s*(.+)$/.exec(
      line,
    );
    if (codexMatch) {
      const candidate = codexMatch[1]?.trim();
      if (candidate) paths.add(candidate);
      continue;
    }
    const unifiedMatch = /^(?:---|\+\+\+)\s+(.+)$/.exec(line);
    if (unifiedMatch) {
      let candidate = unifiedMatch[1]?.trim() ?? "";
      candidate = candidate.split("\t")[0]?.trim() ?? "";
      if (!candidate || candidate === "/dev/null") continue;
      if (candidate.startsWith("a/") || candidate.startsWith("b/")) {
        candidate = candidate.slice(2);
      }
      if (candidate) paths.add(candidate);
    }
  }
  return Array.from(paths);
}
