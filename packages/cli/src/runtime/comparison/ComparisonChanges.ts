import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { HIDDEN_CHILD_PROCESS_OPTIONS, resolveSafePath } from "@cobun-oven/shared";
import type { Proposal } from "../../workspace-protocol/Comparison.js";

function git(cwd: string, args: string[], input?: string) {
  return execFileSync("git", args, {
    cwd,
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    input,
  }).trim();
}

/** Compare a dirty snapshot by its contents, not by its temporary commit timestamp. */
export function comparisonBaseline(cwd: string, base: string) {
  return base + ":" + git(cwd, ["rev-parse", "HEAD^{tree}"]);
}

function blobPair(patch: string) {
  return /^index ([a-f0-9]{40}|[a-f0-9]{64})\.\.([a-f0-9]{40}|[a-f0-9]{64})(?: (100(?:644|755)))?$/m
    .exec(patch);
}

/** Limit direct application to complete plain-text deltas from a live isolated checkout. */
export function canApplyProposal(r: Proposal) {
  return r.status === "completed" && r.changes.length > 0
    && r.changes.every(({ patch, file }) =>
      !!patch && !!blobPair(patch)
      && !/^(?:old mode|new mode|rename |copy |GIT binary patch)/m.test(patch)
      && !/(?:^|\/)\.(?:git|cobun)(?:\/|$)/i.test(file)
      && !file.includes("\\")
      && !file.split("/").some(part => !part || part === "." || part === "..")
    );
}

/** Only server-owned patches, with the original file identities intact. Never stage or commit. */
export function applyProposal(root: string, base: string, r: Proposal, undo: boolean) {
  if (!canApplyProposal(r) || git(root, ["rev-parse", "HEAD"]) !== base.split(":")[0])
    throw Error("Stale proposal");
  for (const { file, patch } of r.changes) {
    const path = resolveSafePath(root, file);
    const pair = blobPair(patch!)!;
    const expected = pair[undo ? 2 : 1];
    // Git stores the executable bit outside the blob, on a separate line for adds/deletes.
    const mode = pair[3] ?? /^(?:new|deleted) file mode (100644|100755)$/m.exec(patch!)?.[1];
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (
      /^0+$/.test(expected)
        ? stat !== undefined
        : !stat?.isFile() || stat.nlink !== 1 || !mode
          || (process.platform !== "win32" && Boolean(stat.mode & 0o100) !== (mode === "100755"))
          || git(root, ["hash-object", "--no-filters", "--", file]) !== expected
    )
      throw Error("File changed since comparison");
  }
  const input = r.changes.map(c => c.patch).join("");
  const args = ["apply", "--whitespace=nowarn", ...(undo ? ["--reverse"] : [])];
  git(root, [...args, "--check", "-"], input);
  git(root, [...args, "-"], input);
}
