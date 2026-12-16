import path from "node:path";
import { resolveSafePath } from "@cobun-oven/shared";
import { z } from "zod";

const RawAgentOwnershipScopeSchema = z
  .string()
  .trim()
  .min(1)
  .max(1_000)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
    message: "Agent ownership scopes cannot contain control characters.",
  });

/** A normalized workspace-relative ownership scope; `*` owns the workspace. */
export const AgentOwnershipScopeSchema = RawAgentOwnershipScopeSchema.transform(
  (value, context) => {
    const normalized = normalizeUnchecked(value);
    if (!normalized) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Agent ownership scopes must be workspace-relative and cannot traverse directories.",
      });
      return z.NEVER;
    }
    return normalized;
  },
);

export const AgentTaskAccessSchema = z.object({
  mode: z.enum(["read", "write"]),
  scopes: z.array(AgentOwnershipScopeSchema).min(1).max(100),
});

export type NormalizedAgentTaskAccess = z.infer<typeof AgentTaskAccessSchema>;

/** Validate and normalize an ownership scope at the scheduling boundary. */
export function normalizeAgentOwnershipScope(scope: string): string {
  return AgentOwnershipScopeSchema.parse(scope);
}

/** Whether two validated logical ownership scopes cover common files. */
export function agentOwnershipScopesOverlap(
  left: string,
  right: string,
): boolean {
  return ownershipKeysOverlap(
    ownershipKeys([normalizeAgentOwnershipScope(left)]),
    ownershipKeys([normalizeAgentOwnershipScope(right)]),
  );
}

/** Compile validated scopes once. A trailing slash separates siblings from descendants. */
export function ownershipKeys(scopes: readonly string[]): string[] {
  if (scopes.includes("*")) return [""];
  return scopes.map(scope => {
    const key = process.platform === "darwin"
      ? scope.normalize("NFC").toLowerCase()
      : comparableScope(scope);
    return key + "/";
  }).sort();
}

/** Sorted prefix comparison checks two ownership sets in linear time. */
export function ownershipKeysOverlap(left: readonly string[], right: readonly string[]): boolean {
  let i = 0, j = 0;
  while (i < left.length && j < right.length) {
    const a = left[i], b = right[j];
    if (a.startsWith(b) || b.startsWith(a)) return true;
    if (a < b) i++;
    else j++;
  }
  return false;
}

/** Whether a workspace-relative file is owned by one validated scope. */
export function agentOwnershipScopeContains(
  scope: string,
  filePath: string,
): boolean {
  const normalizedScope = normalizeAgentOwnershipScope(scope);
  if (filePath !== filePath.trim()) return false;
  const normalizedFile = normalizeUnchecked(filePath);
  if (!normalizedFile || normalizedFile === "*") return false;
  if (normalizedScope === "*") return true;
  const comparableOwner = comparableScope(normalizedScope);
  const comparableFile = comparableScope(normalizedFile);
  return (
    comparableFile === comparableOwner
    || comparableFile.startsWith(`${comparableOwner}/`)
  );
}

function normalizeUnchecked(scope: string): string | undefined {
  const portable = scope.trim().replace(/\\/g, "/");
  if (portable === "*" || portable.toLowerCase() === "workspace") return "*";
  if (
    portable.startsWith("/")
    || portable.startsWith("//")
    || /^[A-Za-z]:/.test(portable)
  ) {
    return undefined;
  }
  const parts = portable.split("/").filter((part) => part && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) {
    return undefined;
  }
  return parts.join("/");
}

function comparableScope(scope: string): string {
  return process.platform === "win32" ? scope.toLowerCase() : scope;
}

/** Verify both the requested name and its destination, including links below a scoped folder. */
export function ownsEditTargets(
  cwd: string,
  scopes: readonly string[],
  targets: string[],
): boolean {
  if (!targets.length || !scopes.length) return false;
  try {
    const root = resolveSafePath(cwd, ".", "physical");
    return targets.every(target => {
      if (path.sep === "/" && target.includes("\\")) return false;
      const logical = path.relative(cwd, resolveSafePath(cwd, target));
      const physical = path.relative(root, resolveSafePath(cwd, target, "physical"));
      return [logical, physical].every(file =>
        scopes.some(scope => agentOwnershipScopeContains(scope, file))
      );
    });
  } catch {
    return false;
  }
}

/** Stages can narrow delegated scopes. Validate edited approvals against both policies. */
export function editScopeDenial(
  cwd: string,
  paths: string[],
  outputs?: readonly string[],
  scopes?: readonly string[],
) {
  if (
    outputs
    && (!paths.every(file => outputs.includes(file)) || !ownsEditTargets(cwd, outputs, paths))
  )
    return "Output is not authorized for the current stage.";
  if (scopes && !ownsEditTargets(cwd, scopes, paths))
    return "This edit is outside the delegated write scopes.";
}
