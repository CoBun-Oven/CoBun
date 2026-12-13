import { checkWorkspaceBoundary, resolveSafePath, compileProtectedPaths } from "@cobun-oven/shared";
import type { CoBunConfig } from "@cobun-oven/config";
import type { PermissionDecision } from "./types.js";
import type { ToolOperation } from "./ToolOperation.js";
import fs from "fs";
import os from "os";
import path from "path";

import {
  analyzeCommandIndirection,
  extractCommandPaths,
  extractCommandExecutable,
  resolveCommandPathCandidate,
} from "./CommandPathAnalyzer.js";

type Permissions = CoBunConfig["permissions"];

/** Resolve each target against its own allowed root, including existing symlink parents. */
function physicalTarget(roots: readonly string[], resolved: string): string | undefined {
  for (const root of roots) {
    if (!checkWorkspaceBoundary(root, resolved)) continue;
    if (!fs.existsSync(root)) return resolved;
    try {
      return resolveSafePath(root, resolved, "physical");
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Workspace and secret checks are evaluated again at dispatch, never cached across approvals. */
export class PathPolicy {
  private trustedRoots: string[] = [];

  constructor(private readonly workspaceRoot?: string) {}

  /** Active, validated Skill roots authorized for this turn. */
  public setTrustedRoots(roots: string[]): void {
    this.trustedRoots = [...roots];
  }

  private commandTrustedRoots(
    mode: CoBunConfig["permissions"]["mode"],
  ): string[] {
    if (mode !== "auto") return this.trustedRoots;
    const fontRoots = process.platform === "win32"
      ? [path.join(process.env.WINDIR || "C:\\Windows", "Fonts")]
      : process.platform === "darwin"
      ? [
        "/Library/Fonts",
        "/System/Library/Fonts",
        path.join(os.homedir(), "Library", "Fonts"),
      ]
      : [
        "/usr/share/fonts",
        "/usr/local/share/fonts",
        path.join(os.homedir(), ".local", "share", "fonts"),
      ];
    return Array.from(
      new Set([...this.trustedRoots, os.tmpdir(), ...fontRoots]),
    );
  }

  private isTrustedExecutable(resolved: string): boolean {
    const executableDirectory = path.resolve(path.dirname(resolved));
    const pathRoots = (process.env.PATH || "")
      .split(path.delimiter)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => path.resolve(entry));
    try {
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) return false;
      const canonicalExecutable = fs.realpathSync(resolved);
      const trusted = pathRoots.some((entry) => {
        if (entry === executableDirectory) return true;
        try {
          return (
            fs.realpathSync(path.join(entry, path.basename(resolved)))
            === canonicalExecutable
          );
        } catch {
          return false;
        }
      });
      if (!trusted) return false;
      return process.platform === "win32"
        ? /\.(?:exe|cmd|bat|com)$/i.test(resolved)
        : (stat.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  }

  public evaluate(op: ToolOperation, permissions: Permissions): PermissionDecision | undefined {
    const { name, risk, targets, command } = op;
    if (!command && !targets.length) return;
    const { mode, protectSecrets, protectedPaths } = permissions;
    const guard = (reason: string, hint = ""): PermissionDecision =>
      mode === "strict"
        ? { action: "deny", risk, reason: reason + ", blocked under strict mode." }
        : { action: "ask", risk, reason: reason + "." + hint };
    const protectedPath = protectSecrets ? compileProtectedPaths(protectedPaths) : () => false;
    const root = this.workspaceRoot;
    const roots = root ? [root, ...(risk === "read" ? this.trustedRoots : [])] : [];
    for (const target of targets) {
      const physical = root ? physicalTarget(roots, path.resolve(root, target)) : target;
      if (protectedPath(target) || (physical && protectedPath(physical)))
        return guard(`Tool requested access to protected path "${target}"`);
      if (!physical)
        return guard(
          `${
            name === "apply_patch" ? "Patch" : "Tool"
          } references "${target}" outside the workspace`,
        );
    }
    if (!command) return;
    const indirection = analyzeCommandIndirection(command);
    if (indirection.opaque && (mode === "strict" || mode === "auto"))
      return guard(`Command cannot be statically bounded because ${indirection.reason}`);
    const { pathTokens, bareTokens } = extractCommandPaths(command);
    const protectedHit = [...pathTokens, ...bareTokens].find(protectedPath);
    if (protectedHit) return guard(`Command references protected path "${protectedHit}"`);
    if (!root) return;
    const trusted = this.commandTrustedRoots(mode);
    const executable = extractCommandExecutable(command);
    // A local link need not contain a slash. Avoid resolving every ordinary argument.
    const aliases = bareTokens.filter(token => {
      const candidate = path.resolve(root, token);
      return fs.existsSync(candidate)
        && fs.lstatSync(candidate, { throwIfNoEntry: false })?.isSymbolicLink();
    });
    for (const token of new Set([...pathTokens, ...aliases])) {
      const resolved = resolveCommandPathCandidate(token, root);
      if (!resolved) return guard(`Command path "${token}" contains an unresolved expansion`);
      const inside = checkWorkspaceBoundary(root, resolved);
      const physical = physicalTarget(inside ? [root] : trusted, resolved);
      if (physical) {
        if (protectedPath(physical)) return guard(`Command references protected path "${token}"`);
        continue;
      }
      if (inside)
        return guard(
          `Command path "${token}" does not resolve safely inside the workspace`,
          " It may traverse a symbolic link or junction.",
        );
      if (mode === "auto" && token === executable && this.isTrustedExecutable(resolved)) continue;
      return guard(`Command references "${token}" outside the workspace`);
    }
  }
}
