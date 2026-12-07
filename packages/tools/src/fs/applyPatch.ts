import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { atomicWriteToolFile } from "./atomicWrite.js";
import { MAX_TOOL_FILE_BYTES } from "./fileLimits.js";
import { hasFullHostAccess, resolveToolPath } from "./toolPaths.js";

export const ApplyPatchInputSchema = z.object({
  patch: z
    .string()
    .trim()
    .min(1)
    .max(2_000_000)
    .describe(
      "Patch text in Codex format (*** Begin Patch ... *** End Patch with Add/Update/Delete File hunks) or standard unified diff format (--- a/... +++ b/...).",
    ),
});

export type ApplyPatchInput = z.infer<typeof ApplyPatchInputSchema>;

export interface ApplyPatchResultData {
  filesAdded: number;
  filesUpdated: number;
  filesDeleted: number;
  filesMoved: number;
  hunksApplied: number;
  paths: string[];
}

interface PatchHunk {
  header: string;
  oldStartHint?: number;
  lines: Array<{ kind: "context" | "add" | "remove"; text: string }>;
  endOfFile: boolean;
}

type PatchOp =
  | { kind: "add"; path: string; lines: string[] }
  | { kind: "delete"; path: string }
  | { kind: "update"; path: string; moveTo?: string; hunks: PatchHunk[] };

interface PlannedFileWrite {
  kind: "write";
  requestedPath: string;
  resolvedPath: string;
  content: string;
  expectedCurrentContent: string | null;
  existed: boolean;
  originalContent: string | undefined;
}

interface PlannedFileDelete {
  kind: "delete";
  requestedPath: string;
  resolvedPath: string;
  originalContent: string;
}

type PlannedAction = PlannedFileWrite | PlannedFileDelete;

/** Extract all file paths referenced by a Codex or unified diff patch. */
export function extractApplyPatchPaths(patch: string): string[] {
  const paths = new Set<string>();
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  for (const line of lines) {
    const codexMatch = /^\*\*\*\s+(?:Add File|Delete File|Update File|Move to):\s*(.+)$/.exec(
      line,
    );
    if (codexMatch) {
      const candidate = codexMatch[1]?.trim();
      if (candidate) paths.add(candidate);
      continue;
    }
    const unifiedMatch = /^(?:---|\+\+\+)\s+(.+)$/.exec(line);
    if (unifiedMatch) {
      const candidate = normalizeUnifiedDiffPath(unifiedMatch[1] ?? "");
      if (candidate) paths.add(candidate);
    }
  }
  return Array.from(paths);
}

function normalizeUnifiedDiffPath(raw: string): string | undefined {
  const trimmed = (raw.split("\t")[0] ?? "").trim();
  if (!trimmed || trimmed === "/dev/null") return undefined;
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2).trim() || undefined;
  }
  return trimmed;
}

function parsePatchOperations(patchText: string): PatchOp[] {
  const normalized = patchText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.some((line) => /^\*\*\*\s+(?:Add File|Delete File|Update File):/.test(line))) {
    return parseCodexPatch(lines);
  }
  return parseUnifiedDiffPatch(lines);
}

function parseCodexPatch(lines: string[]): PatchOp[] {
  const ops: PatchOp[] = [];
  let index = 0;

  while (index < lines.length && lines[index]?.trim() === "*** Begin Patch") {
    index++;
  }

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "*** End Patch") break;
    if (line.trim() === "" || line.trim() === "*** Begin Patch") {
      index++;
      continue;
    }

    const addMatch = /^\*\*\*\s+Add File:\s*(.+)$/.exec(line);
    if (addMatch) {
      const path = addMatch[1]!.trim();
      if (!path) throw new Error("Empty file path in *** Add File.");
      index++;
      const addedLines: string[] = [];
      while (index < lines.length && !isCodexHeader(lines[index] ?? "")) {
        const body = lines[index] ?? "";
        if (body.startsWith("+")) {
          addedLines.push(body.slice(1));
        } else if (body.trim() !== "") {
          throw new Error(
            `Expected '+' line inside *** Add File (${path}) at line ${index + 1}.`,
          );
        }
        index++;
      }
      ops.push({ kind: "add", path, lines: addedLines });
      continue;
    }

    const delMatch = /^\*\*\*\s+Delete File:\s*(.+)$/.exec(line);
    if (delMatch) {
      const path = delMatch[1]!.trim();
      if (!path) throw new Error("Empty file path in *** Delete File.");
      ops.push({ kind: "delete", path });
      index++;
      continue;
    }

    const updMatch = /^\*\*\*\s+Update File:\s*(.+)$/.exec(line);
    if (updMatch) {
      const path = updMatch[1]!.trim();
      if (!path) throw new Error("Empty file path in *** Update File.");
      index++;
      let moveTo: string | undefined;
      const moveMatch = /^\*\*\*\s+Move to:\s*(.+)$/.exec(lines[index] ?? "");
      if (moveMatch) {
        moveTo = moveMatch[1]!.trim();
        if (!moveTo) throw new Error(`Empty target path in *** Move to for ${path}.`);
        index++;
      }

      const hunks: PatchHunk[] = [];
      while (index < lines.length && !isCodexHeader(lines[index] ?? "")) {
        const current = lines[index] ?? "";
        if (current.trim() === "") {
          index++;
          continue;
        }
        if (!current.startsWith("@@")) {
          throw new Error(
            `Expected @@ hunk header inside *** Update File (${path}) at line ${index + 1}.`,
          );
        }
        const hunk = parseHunkHeader(current);
        index++;
        while (index < lines.length && !isCodexHeader(lines[index] ?? "")) {
          const hLine = lines[index] ?? "";
          if (hLine.startsWith("@@")) break;
          if (hLine.trim() === "*** End of File") {
            hunk.endOfFile = true;
            index++;
            continue;
          }
          if (hLine.startsWith("\\ No newline at end of file")) {
            index++;
            continue;
          }
          const prefix = hLine[0];
          if (prefix === " " || prefix === "+" || prefix === "-") {
            hunk.lines.push({
              kind: prefix === "+" ? "add" : prefix === "-" ? "remove" : "context",
              text: hLine.slice(1),
            });
            index++;
          } else if (hLine === "" && index === lines.length - 1) {
            index++;
          } else {
            throw new Error(
              `Invalid hunk line prefix in ${path} at line ${
                index + 1
              }: expected ' ', '+', or '-'.`,
            );
          }
        }
        if (hunk.lines.length === 0) {
          throw new Error(`Empty hunk in *** Update File (${path}).`);
        }
        hunks.push(hunk);
      }
      if (hunks.length === 0 && !moveTo) {
        throw new Error(`*** Update File (${path}) contains no hunks or move target.`);
      }
      ops.push({ kind: "update", path, moveTo, hunks });
      continue;
    }

    throw new Error(`Unexpected patch header at line ${index + 1}: ${line}`);
  }

  return ops;
}

function parseUnifiedDiffPatch(lines: string[]): PatchOp[] {
  const ops: PatchOp[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.startsWith("--- ")) {
      index++;
      continue;
    }
    const oldRaw = line.slice(4);
    const nextLine = lines[index + 1] ?? "";
    if (!nextLine.startsWith("+++ ")) {
      throw new Error(`Missing +++ header after ${line} at line ${index + 1}.`);
    }
    const newRaw = nextLine.slice(4);
    const oldPath = normalizeUnifiedDiffPath(oldRaw);
    const newPath = normalizeUnifiedDiffPath(newRaw);
    index += 2;

    const hunks: PatchHunk[] = [];
    while (
      index < lines.length && !lines[index]!.startsWith("--- ")
      && !lines[index]!.startsWith("diff --git ")
    ) {
      const current = lines[index] ?? "";
      if (!current.startsWith("@@")) {
        if (current.trim() === "" || current.startsWith("index ")) {
          index++;
          continue;
        }
        break;
      }
      const hunk = parseHunkHeader(current);
      index++;
      while (index < lines.length) {
        const hLine = lines[index] ?? "";
        if (hLine.startsWith("@@") || hLine.startsWith("--- ") || hLine.startsWith("diff --git ")) {
          break;
        }
        if (hLine.startsWith("\\ No newline at end of file")) {
          index++;
          continue;
        }
        const prefix = hLine[0];
        if (prefix === " " || prefix === "+" || prefix === "-") {
          hunk.lines.push({
            kind: prefix === "+" ? "add" : prefix === "-" ? "remove" : "context",
            text: hLine.slice(1),
          });
          index++;
        } else if (hLine === "" && index === lines.length - 1) {
          index++;
        } else {
          break;
        }
      }
      if (hunk.lines.length > 0) hunks.push(hunk);
    }

    if (!oldPath && newPath) {
      const addedLines = hunks.flatMap((h) =>
        h.lines.filter((l) => l.kind === "add" || l.kind === "context").map((l) => l.text)
      );
      ops.push({ kind: "add", path: newPath, lines: addedLines });
    } else if (oldPath && !newPath) {
      ops.push({ kind: "delete", path: oldPath });
    } else if (oldPath && newPath) {
      ops.push({
        kind: "update",
        path: oldPath,
        ...(oldPath !== newPath ? { moveTo: newPath } : {}),
        hunks,
      });
    } else {
      throw new Error("Unified diff header had /dev/null for both --- and +++.");
    }
  }

  return ops;
}

function isCodexHeader(line: string): boolean {
  return /^\*\*\*\s+(?:Begin Patch|End Patch|Add File:|Delete File:|Update File:)/.test(
    line,
  );
}

function parseHunkHeader(header: string): PatchHunk {
  const match = /^@@\s+-(\d+)(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/.exec(header);
  return {
    header,
    oldStartHint: match ? Math.max(0, Number(match[1]) - 1) : undefined,
    lines: [],
    endOfFile: false,
  };
}

function applyHunksToContent(
  originalText: string,
  hunks: PatchHunk[],
  filePath: string,
): string {
  const useCrlf = originalText.includes("\r\n");
  const normalized = originalText.replace(/\r\n/g, "\n");
  const hadTrailingNewline = normalized.endsWith("\n");
  const lines = normalized === ""
    ? []
    : (hadTrailingNewline ? normalized.slice(0, -1).split("\n") : normalized.split("\n"));

  let searchStart = 0;
  for (let hunkIdx = 0; hunkIdx < hunks.length; hunkIdx++) {
    const hunk = hunks[hunkIdx]!;
    const expectedOld = hunk.lines
      .filter((entry) => entry.kind === "context" || entry.kind === "remove")
      .map((entry) => entry.text);
    const replacement = hunk.lines
      .filter((entry) => entry.kind === "context" || entry.kind === "add")
      .map((entry) => entry.text);

    if (expectedOld.length === 0) {
      const insertAt = hunk.endOfFile ? lines.length : Math.min(searchStart, lines.length);
      lines.splice(insertAt, 0, ...replacement);
      searchStart = insertAt + replacement.length;
      continue;
    }

    const matchAt = findHunkMatch(
      lines,
      expectedOld,
      searchStart,
      hunk.oldStartHint,
      hunk.endOfFile,
      filePath,
      hunkIdx + 1,
    );
    lines.splice(matchAt, expectedOld.length, ...replacement);
    searchStart = matchAt + replacement.length;
  }

  let result = lines.join("\n");
  if (lines.length > 0 && (hadTrailingNewline || result.length > 0)) {
    result += "\n";
  }
  return useCrlf ? result.replace(/\n/g, "\r\n") : result;
}

function findHunkMatch(
  fileLines: string[],
  expectedOld: string[],
  searchStart: number,
  oldStartHint: number | undefined,
  endOfFile: boolean,
  filePath: string,
  hunkNumber: number,
): number {
  const maxIndex = fileLines.length - expectedOld.length;
  if (maxIndex < 0) {
    throw new Error(
      `Hunk #${hunkNumber} in "${filePath}" could not match because the file is shorter than expected.`,
    );
  }

  const exactMatches: number[] = [];
  for (let i = Math.max(0, searchStart); i <= maxIndex; i++) {
    if (sliceMatches(fileLines, i, expectedOld, (a, b) => a === b)) {
      exactMatches.push(i);
    }
  }
  if (exactMatches.length === 1) return exactMatches[0]!;
  if (exactMatches.length > 1) {
    if (endOfFile) return exactMatches[exactMatches.length - 1]!;
    if (oldStartHint !== undefined && exactMatches.includes(oldStartHint)) {
      return oldStartHint;
    }
    return exactMatches[0]!;
  }

  // Fallback: ignore leading/trailing whitespace differences.
  const trimmedMatches: number[] = [];
  for (let i = Math.max(0, searchStart); i <= maxIndex; i++) {
    if (sliceMatches(fileLines, i, expectedOld, (a, b) => a.trim() === b.trim())) {
      trimmedMatches.push(i);
    }
  }
  if (trimmedMatches.length === 1) return trimmedMatches[0]!;
  if (trimmedMatches.length > 1) {
    throw new Error(
      `Hunk #${hunkNumber} in "${filePath}" matched multiple locations (${trimmedMatches.length}); include more context lines.`,
    );
  }

  throw new Error(
    `Hunk #${hunkNumber} in "${filePath}" failed to match existing file content.`,
  );
}

function sliceMatches(
  fileLines: string[],
  start: number,
  expected: string[],
  equals: (a: string, b: string) => boolean,
): boolean {
  for (let offset = 0; offset < expected.length; offset++) {
    if (!equals(fileLines[start + offset] ?? "", expected[offset] ?? "")) {
      return false;
    }
  }
  return true;
}

/** Atomically apply multi-file Codex or unified diff patches with rollback safety. */
export class ApplyPatchTool implements CoBunTool<ApplyPatchInput, ApplyPatchResultData> {
  name = "apply_patch";
  description =
    "Atomically apply a multi-file patch (Codex *** Begin Patch format or unified diff) inside the workspace. All hunks and path boundaries are validated before writing, with transactional rollback on errors.";
  inputSchema = ApplyPatchInputSchema;
  risk = "write" as const;
  execution = {
    version: 2 as const,
    readOnly: false,
    idempotent: false,
    concurrency: "exclusive" as const,
    cancellation: "boundary" as const,
  };

  async execute(
    input: ApplyPatchInput,
    ctx: ToolContext,
  ): Promise<ToolResult<ApplyPatchResultData>> {
    try {
      const ops = parsePatchOperations(input.patch);
      if (ops.length === 0) {
        return { ok: false, error: "Patch contains no file operations." };
      }

      const allowOutsideWorkspace = hasFullHostAccess(ctx);
      const actions: PlannedAction[] = [];
      const seenPaths = new Set<string>();
      let filesAdded = 0;
      let filesUpdated = 0;
      let filesDeleted = 0;
      let filesMoved = 0;
      let hunksApplied = 0;

      for (const op of ops) {
        const sourceResolved = resolveToolPath(ctx, op.path);
        if (seenPaths.has(sourceResolved)) {
          return {
            ok: false,
            error: `Duplicate patch operation for "${op.path}". Combine hunks under one section.`,
          };
        }
        seenPaths.add(sourceResolved);

        if (op.kind === "add") {
          const existing = readBoundedRegularFile(sourceResolved, MAX_TOOL_FILE_BYTES);
          if (existing !== undefined || existsSync(sourceResolved)) {
            return { ok: false, error: `Cannot add file because it already exists: ${op.path}` };
          }
          const content = op.lines.length > 0 ? `${op.lines.join("\n")}\n` : "";
          actions.push({
            kind: "write",
            requestedPath: op.path,
            resolvedPath: sourceResolved,
            content,
            expectedCurrentContent: null,
            existed: false,
            originalContent: undefined,
          });
          filesAdded++;
          continue;
        }

        const originalContent = readBoundedRegularFile(sourceResolved, MAX_TOOL_FILE_BYTES);
        if (originalContent === undefined) {
          return { ok: false, error: `File not found: ${op.path}` };
        }

        if (op.kind === "delete") {
          actions.push({
            kind: "delete",
            requestedPath: op.path,
            resolvedPath: sourceResolved,
            originalContent,
          });
          filesDeleted++;
          continue;
        }

        const nextContent = op.hunks.length > 0
          ? applyHunksToContent(originalContent, op.hunks, op.path)
          : originalContent;
        hunksApplied += op.hunks.length;

        if (op.moveTo && op.moveTo !== op.path) {
          const destResolved = resolveToolPath(ctx, op.moveTo);
          if (seenPaths.has(destResolved)) {
            return {
              ok: false,
              error: `Destination path collides with another patch entry: ${op.moveTo}`,
            };
          }
          seenPaths.add(destResolved);
          const existingDest = readBoundedRegularFile(destResolved, MAX_TOOL_FILE_BYTES);
          if (existingDest !== undefined || existsSync(destResolved)) {
            return {
              ok: false,
              error:
                `Cannot move "${op.path}" to "${op.moveTo}" because destination already exists.`,
            };
          }
          actions.push({
            kind: "write",
            requestedPath: op.moveTo,
            resolvedPath: destResolved,
            content: nextContent,
            expectedCurrentContent: null,
            existed: false,
            originalContent: undefined,
          });
          actions.push({
            kind: "delete",
            requestedPath: op.path,
            resolvedPath: sourceResolved,
            originalContent,
          });
          filesMoved++;
        } else {
          actions.push({
            kind: "write",
            requestedPath: op.path,
            resolvedPath: sourceResolved,
            content: nextContent,
            expectedCurrentContent: originalContent,
            existed: true,
            originalContent,
          });
          filesUpdated++;
        }
      }

      const applied: PlannedAction[] = [];
      try {
        for (const action of actions) {
          if (action.kind === "write") {
            atomicWriteToolFile(
              ctx.cwd,
              action.requestedPath,
              action.content,
              action.expectedCurrentContent,
              { allowOutsideWorkspace },
            );
          } else {
            unlinkSync(action.resolvedPath);
          }
          applied.push(action);
        }
      } catch (commitError: unknown) {
        for (let i = applied.length - 1; i >= 0; i--) {
          const item = applied[i]!;
          try {
            if (item.kind === "delete") {
              mkdirSync(dirname(item.resolvedPath), { recursive: true });
              atomicWriteToolFile(
                ctx.cwd,
                item.requestedPath,
                item.originalContent,
                null,
                { allowOutsideWorkspace },
              );
            } else if (item.existed && item.originalContent !== undefined) {
              atomicWriteToolFile(
                ctx.cwd,
                item.requestedPath,
                item.originalContent,
                undefined,
                { allowOutsideWorkspace },
              );
            } else if (existsSync(item.resolvedPath)) {
              unlinkSync(item.resolvedPath);
            }
          } catch {
            // Best-effort rollback for prior committed entries.
          }
        }
        return {
          ok: false,
          error: commitError instanceof Error ? commitError.message : String(commitError),
        };
      }

      const summaryPaths = extractApplyPatchPaths(input.patch);
      return {
        ok: true,
        data: {
          filesAdded,
          filesUpdated,
          filesDeleted,
          filesMoved,
          hunksApplied,
          paths: summaryPaths,
        },
        display:
          `Applied patch (+${filesAdded} added, ~${filesUpdated} updated, -${filesDeleted} deleted, ->${filesMoved} moved): ${
            summaryPaths.join(", ")
          }`,
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
