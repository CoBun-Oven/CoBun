import { createHash } from "node:crypto";
import { z } from "zod";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { recoveryFilePath } from "./toolPaths.js";
import { commitPatch, type PatchChange, readPatchTarget } from "./patchTransaction.js";

export const ApplyPatchInputSchema = z.object({
  patch: z
    .string()
    .min(1)
    .max(2_000_000)
    .refine(text => text.trim().length > 0, "Patch is empty.")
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
  lines: Array<{ kind: "context" | "add" | "remove"; text: string; noNewline?: boolean }>;
  endOfFile: boolean;
}

type PatchOp =
  | { kind: "add"; path: string; lines: string[]; noNewline?: boolean }
  | { kind: "delete"; path: string; expectedText?: string }
  | { kind: "update"; path: string; moveTo?: string; hunks: PatchHunk[] };

/** Extract all file paths referenced by a Codex or unified diff patch. */
export function extractApplyPatchPaths(patch: string): string[] {
  try {
    return patchOperationPaths(parsePatchOperations(patch));
  } catch {
    return [];
  }
}

function patchOperationPaths(operations: PatchOp[]): string[] {
  return [
    ...new Set(
      operations.flatMap(op =>
        op.kind === "update" && op.moveTo ? [op.path, op.moveTo] : [op.path]
      ),
    ),
  ];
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
      const counts = /^@@\s+-\d+(?:,(\d+))?\s+\+\d+(?:,(\d+))?\s+@@/.exec(current);
      if (!counts) throw new Error(`Invalid unified diff hunk header: ${current}`);
      let oldRemaining = Number(counts[1] ?? 1);
      let newRemaining = Number(counts[2] ?? 1);
      index++;
      while (oldRemaining || newRemaining) {
        const body = lines[index++] ?? "";
        const prefix = body[0];
        if (prefix !== " " && prefix !== "-" && prefix !== "+")
          throw new Error(`Incomplete unified diff hunk at line ${index}.`);
        if (prefix !== "+") oldRemaining--;
        if (prefix !== "-") newRemaining--;
        if (oldRemaining < 0 || newRemaining < 0)
          throw new Error("Unified diff hunk exceeds its declared line counts.");
        const noNewline = lines[index] === "\\ No newline at end of file";
        if (noNewline) index++;
        hunk.lines.push({
          kind: prefix === "+" ? "add" : prefix === "-" ? "remove" : "context",
          text: body.slice(1),
          noNewline,
        });
      }
      if (hunk.lines.length > 0) hunks.push(hunk);
    }

    if (!oldPath && newPath) {
      const body = hunks.flatMap(hunk => hunk.lines);
      if (body.some(line => line.kind !== "add"))
        throw new Error("A new file diff must contain only additions.");
      ops.push({
        kind: "add",
        path: newPath,
        lines: body.map(line => line.text),
        noNewline: body.at(-1)?.noNewline,
      });
    } else if (oldPath && !newPath) {
      const body = hunks.flatMap(hunk => hunk.lines);
      if (body.some(line => line.kind !== "remove"))
        throw new Error("A deleted file diff must contain only deletions.");
      const expectedText = body.map(line => line.text + (line.noNewline ? "" : "\n")).join("");
      ops.push({ kind: "delete", path: oldPath, expectedText });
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

  let finalNewline = hadTrailingNewline;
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
      if (insertAt === lines.length) finalNewline = !hunk.lines.at(-1)?.noNewline;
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
    if (matchAt + expectedOld.length === lines.length && /^@@\s+-\d/.test(hunk.header)) {
      const lastOutput = hunk.lines.filter(line => line.kind !== "remove").at(-1);
      finalNewline = !lastOutput?.noNewline;
    }
    lines.splice(matchAt, expectedOld.length, ...replacement);
    searchStart = matchAt + replacement.length;
  }

  let result = lines.join("\n");
  if (lines.length > 0 && finalNewline) {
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

/** Apply preflighted Codex or unified diff patches with guarded rollback on failure. */
export class ApplyPatchTool implements CoBunTool<ApplyPatchInput, ApplyPatchResultData> {
  name = "apply_patch";
  description =
    "Apply a multi-file patch (Codex *** Begin Patch format or unified diff) inside the workspace. All hunks and path boundaries are validated before writing, with guarded rollback and per-file conflict reporting on errors.";
  inputSchema = ApplyPatchInputSchema;
  risk = "write" as const;
  execution = {
    version: 2 as const,
    readOnly: false,
    idempotent: false,
    concurrency: "exclusive" as const,
    cancellation: "boundary" as const,
  };

  recoveryIdentity(input: ApplyPatchInput, workspaceRoot: string) {
    try {
      return parsePatchOperations(input.patch).map(op => ({
        ...op,
        path: recoveryFilePath(workspaceRoot, op.path),
        ...(op.kind === "update" && op.moveTo
          ? {
            moveTo: recoveryFilePath(workspaceRoot, op.moveTo),
            moveRequested: op.moveTo !== op.path,
          }
          : {}),
      }));
    } catch {
      // Malformed proposals can still have an interrupted pre-tool hook.
      return input;
    }
  }

  async execute(
    input: ApplyPatchInput,
    ctx: ToolContext,
  ): Promise<ToolResult<ApplyPatchResultData>> {
    try {
      const ops = parsePatchOperations(input.patch);
      if (ops.length === 0) {
        return { ok: false, error: "Patch contains no file operations." };
      }

      const actions: PatchChange[] = [];
      const seenPaths = new Set<string>();
      const targetFor = (path: string) => {
        const target = readPatchTarget(ctx, path);
        ctx.fileVersions?.assertCurrent(target.location, target.before?.text, path);
        if (seenPaths.has(target.location))
          throw new Error(
            `Duplicate patch operation for "${path}". Combine hunks under one section.`,
          );
        seenPaths.add(target.location);
        return target;
      };
      let filesAdded = 0;
      let filesUpdated = 0;
      let filesDeleted = 0;
      let filesMoved = 0;
      let hunksApplied = 0;

      for (const op of ops) {
        const target = targetFor(op.path);
        if (op.kind === "add") {
          if (target.before)
            throw new Error(`Cannot add file because it already exists: ${op.path}`);
          const text = op.lines.length ? op.lines.join("\n") + (op.noNewline ? "" : "\n") : "";
          actions.push({
            ...target,
            after: { text, mode: process.platform === "win32" ? 0o666 : 0o600 },
          });
          filesAdded++;
          continue;
        }
        if (!target.before) throw new Error(`File not found: ${op.path}`);
        if (op.kind === "delete") {
          ctx.fileVersions?.assertComplete(target.location, op.path);
          if (
            op.expectedText !== undefined
            && target.before.text.replaceAll("\r\n", "\n") !== op.expectedText
          )
            throw new Error(`The deletion diff no longer matches ${op.path}.`);
          actions.push({ ...target, after: null });
          filesDeleted++;
          continue;
        }
        const text = op.hunks.length
          ? applyHunksToContent(target.before.text, op.hunks, op.path)
          : target.before.text;
        const after = { text, mode: target.before.mode };
        hunksApplied += op.hunks.length;
        if (op.moveTo && op.moveTo !== op.path) {
          const destination = targetFor(op.moveTo);
          if (destination.before) throw new Error(`Move destination already exists: ${op.moveTo}`);
          actions.push({ ...destination, after }, { ...target, after: null });
          filesMoved++;
        } else {
          actions.push({ ...target, after });
          filesUpdated++;
        }
      }

      const failure = await commitPatch(ctx, actions);
      if (failure) return { ok: false, error: failure.message, failure };

      for (const action of actions) {
        ctx.fileVersions?.observe(action.location, action.after?.text);
      }
      const summaryPaths = patchOperationPaths(ops);
      return {
        ok: true,
        metadata: {
          patchOriginals: actions.flatMap(action =>
            action.before
              ? [{
                path: action.path,
                beforeHash: createHash("sha256").update(action.before.text).digest("hex"),
              }]
              : []
          ),
        },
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
