import { lstatSync, unlinkSync } from "node:fs";
import { basename, dirname, join, parse, relative } from "node:path";
import {
  checkWorkspaceBoundary,
  readBoundedRegularFileBuffer,
  resolveSafePath,
} from "@cobun-oven/shared";
import type { ToolContext, ToolFailure } from "../types.js";
import { assertExpectedContent, atomicWriteToolFile } from "./atomicWrite.js";
import { MAX_TOOL_FILE_BYTES } from "./fileLimits.js";
import { hasFullHostAccess, resolveToolPath } from "./toolPaths.js";

interface PatchFile {
  text: string;
  mode: number;
}

export interface PatchTarget {
  path: string;
  location: string;
  before: PatchFile | null;
}

export interface PatchChange extends PatchTarget {
  after: PatchFile | null;
}

function locationOf(ctx: ToolContext, path: string): string {
  const lexical = resolveToolPath(ctx, path);
  const root = hasFullHostAccess(ctx) ? parse(lexical).root : ctx.cwd;
  // Pin the parent directory but leave the file itself subject to the regular-file check.
  return join(resolveSafePath(root, dirname(lexical), "physical"), basename(lexical));
}

/** Read a reversible text file, keeping its exact UTF-8 representation and ordinary permission bits. */
export function readPatchTarget(ctx: ToolContext, path: string): PatchTarget {
  const location = locationOf(ctx, path);
  const bytes = readBoundedRegularFileBuffer(location, MAX_TOOL_FILE_BYTES);
  if (!bytes) return { path, location, before: null };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`Cannot apply a text patch to invalid UTF-8: ${path}`);
  }
  const mode = lstatSync(location).mode & 0o777;
  return { path, location, before: { text, mode } };
}

function changeFile(
  ctx: ToolContext,
  target: PatchTarget,
  expected: PatchFile | null,
  desired: PatchFile | null,
): void {
  if (locationOf(ctx, target.path) !== target.location)
    throw new Error(`The patch target directory changed: ${target.path}`);
  if (desired) {
    atomicWriteToolFile(
      resolveSafePath(ctx.cwd, ".", "physical"),
      target.location,
      desired.text,
      expected?.text ?? null,
      {
        allowOutsideWorkspace: hasFullHostAccess(ctx),
        expectedMode: expected?.mode,
        mode: desired.mode,
      },
    );
  } else if (expected) {
    assertExpectedContent(target.location, expected.text, expected.mode);
    unlinkSync(target.location);
  }
}

/** Apply preflighted changes in order and compensate confirmed writes in reverse order. */
export async function commitPatch(
  ctx: ToolContext,
  changes: PatchChange[],
): Promise<ToolFailure | undefined> {
  const root = resolveSafePath(ctx.cwd, ".", "physical");
  const applied: { change: PatchChange; record?: { discard(): void } }[] = [];
  const retainedCheckpoints: string[] = [];
  let failedPath = "";
  try {
    for (const change of changes) {
      failedPath = change.path;
      ctx.abortSignal?.throwIfAborted();
      const record = ctx.checkpointPatchFile && checkWorkspaceBoundary(root, change.location)
        ? await ctx.checkpointPatchFile(
          relative(root, change.location),
          change.before,
          change.after,
        )
        : undefined;
      try {
        ctx.abortSignal?.throwIfAborted();
        changeFile(ctx, change, change.before, change.after);
      } catch (error) {
        if (record) {
          try {
            if (locationOf(ctx, change.path) !== change.location) throw new Error("Target moved");
            assertExpectedContent(
              change.location,
              change.before?.text ?? null,
              change.before?.mode,
            );
            record.discard();
          } catch {
            // Publication or record cleanup may have failed after the file changed.
            retainedCheckpoints.push(change.path);
          }
        }
        throw error;
      }
      applied.push({ change, record });
      record?.confirm();
    }
  } catch (error) {
    const unrestoredPaths: string[] = [];
    for (const { change, record } of applied.reverse()) {
      try {
        changeFile(ctx, change, change.after, change.before);
      } catch {
        unrestoredPaths.push(change.path);
        continue;
      }
      try {
        record?.discard();
      } catch {
        retainedCheckpoints.push(change.path);
      }
    }
    let message = `Could not apply patch to ${failedPath}: ${
      error instanceof Error ? error.message : String(error)
    }`;
    if (unrestoredPaths.length)
      message += ` Review files left in place: ${unrestoredPaths.join(", ")}.`;
    if (retainedCheckpoints.length)
      message += ` Retained recovery checkpoints: ${retainedCheckpoints.join(", ")}.`;
    return {
      code: "execution_error",
      message,
      retryable: false,
      details: { failedPath, unrestoredPaths, retainedCheckpoints },
    };
  }
}
