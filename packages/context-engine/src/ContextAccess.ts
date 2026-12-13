import { relative, sep } from "node:path";
import { compileProtectedPaths, resolveSafePath } from "@cobun-oven/shared";
import type { CoBunConfig } from "@cobun-oven/config";

/** Explicit tool approval never authorizes a later automatic prompt read. */
export function contextPathFilter(cwd: string, config: CoBunConfig) {
  const blocked = compileProtectedPaths(
    config.permissions.protectSecrets ? config.permissions.protectedPaths : [],
  );
  const root = resolveSafePath(cwd, ".", "physical");
  return (path: string) => {
    try {
      const lexical = relative(cwd, resolveSafePath(cwd, path)).split(sep).join("/");
      const physical = relative(root, resolveSafePath(cwd, path, "physical")).split(sep).join("/");
      return !blocked(lexical) && !blocked(physical);
    } catch {
      return false;
    }
  };
}
