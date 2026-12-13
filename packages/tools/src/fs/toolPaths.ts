import { isFullAccessEnabled } from "@cobun-oven/config";
import { normalizePath, resolveSafePath } from "@cobun-oven/shared";
import { isAbsolute, relative, resolve, sep } from "path";
import type { ToolContext } from "../types.js";

/** True when filesystem tools may use paths visible to the host account. */
export function hasFullHostAccess(ctx: ToolContext): boolean {
  return Boolean(ctx.config && isFullAccessEnabled(ctx.config));
}

/** Lexical file identity shared by absolute and workspace-relative spellings. */
export function recoveryFilePath(workspaceRoot: string, requestedPath: string): string {
  return relative(workspaceRoot, resolve(workspaceRoot, requestedPath)).split(sep).join("/");
}

/** Resolve a filesystem-tool path against its effective permission scope. */
export function resolveToolPath(
  ctx: ToolContext,
  requestedPath: string,
): string {
  if (!hasFullHostAccess(ctx)) return resolveSafePath(ctx.cwd, requestedPath);
  return normalizePath(
    isAbsolute(requestedPath)
      ? resolve(requestedPath)
      : resolve(ctx.cwd, requestedPath),
  );
}
