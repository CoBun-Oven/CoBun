import { isFileMutationTool, toolTargetPath } from "@cobun-oven/permissions";
import { extractApplyPatchPaths } from "@cobun-oven/tools";
import { createHash } from "crypto";

const AUDIT_CONTENT_MAX_CHARS = 40_000;

export { isFileMutationTool, toolTargetPath };

/** Include both sides of patch moves. Callers enforce their own workspace boundary. */
export function editTargetPaths(toolName: string, args: Record<string, unknown>): string[] {
  if (!isFileMutationTool(toolName)) return [];
  if (toolName === "apply_patch")
    return extractApplyPatchPaths(typeof args.patch === "string" ? args.patch : "");
  const target = toolTargetPath(args);
  return target ? [target] : [];
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function buildAuditDiff(
  filePath: string,
  before: string | null,
  after: string,
): string {
  const bounded = (value: string): string =>
    value.length <= AUDIT_CONTENT_MAX_CHARS
      ? value
      : `${value.slice(0, AUDIT_CONTENT_MAX_CHARS)}\n... [truncated by CoBun audit]`;
  const beforeText = bounded(before ?? "")
    .split("\n")
    .map((line) => `-${line}`)
    .join("\n");
  const afterText = bounded(after)
    .split("\n")
    .map((line) => `+${line}`)
    .join("\n");
  return `--- a/${filePath}\n+++ b/${filePath}\n@@ CoBun recorded before/after @@\n${beforeText}\n${afterText}`;
}
