import { execFileSync } from "node:child_process";
import { relative } from "node:path";
import picocolors from "picocolors";
import type { CoBunLanguage } from "@cobun-oven/config";
import { HIDDEN_CHILD_PROCESS_OPTIONS, redactSecrets, resolveSafePath } from "@cobun-oven/shared";

const MAX_DIFF_CHARS = 60_000;

export interface WorkspaceDiffResult {
  ok: boolean;
  output: string;
  plainOutput: string;
}

function colorizeUnifiedDiff(diff: string): string {
  return diff
    .split("\n")
    .map((line) => {
      if (line.startsWith("diff --git ") || line.startsWith("index ")) {
        return picocolors.bold(picocolors.cyan(line));
      }
      if (line.startsWith("@@")) return picocolors.magenta(line);
      if (line.startsWith("+++ ") || line.startsWith("--- ")) return picocolors.bold(line);
      if (line.startsWith("+")) return picocolors.green(line);
      if (line.startsWith("-")) return picocolors.red(line);
      return line;
    })
    .join("\n");
}

/** Collect a workspace-bounded git status and unified diff summary. */
export function collectWorkspaceDiff(
  cwd: string,
  rawArgs: string,
  language: CoBunLanguage = "en",
): WorkspaceDiffResult {
  const isZh = language !== "en";
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  const staged = tokens.includes("--staged") || tokens.includes("--cached");
  const pathArg = tokens.find((token) => token !== "--staged" && token !== "--cached");

  let pathSpec: string | undefined;
  if (pathArg) {
    try {
      const safe = resolveSafePath(cwd, pathArg);
      pathSpec = relative(cwd, safe) || ".";
    } catch (error: unknown) {
      const msg = redactSecrets(error instanceof Error ? error.message : String(error));
      return {
        ok: false,
        plainOutput: `✖ ${msg}`,
        output: picocolors.red(`✖ ${msg}`),
      };
    }
  }

  try {
    const gitArgs = (base: string[]) => (pathSpec ? [...base, "--", pathSpec] : base);
    const execOpts = {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      cwd,
      encoding: "utf8" as const,
      maxBuffer: 2 * 1024 * 1024,
    };
    const stat = execFileSync(
      "git",
      gitArgs(staged ? ["diff", "--cached", "--stat"] : ["diff", "--stat"]),
      execOpts,
    ).trim();
    const status = staged
      ? ""
      : execFileSync("git", gitArgs(["status", "--short"]), execOpts).trim();
    let patch = execFileSync(
      "git",
      gitArgs(staged ? ["diff", "--cached", "--no-color"] : ["diff", "--no-color"]),
      execOpts,
    ).trim();

    if (!stat && !status && !patch) {
      const clean = staged
        ? (isZh ? "✔ 暂存区没有待提交改动。" : "✔ No staged changes.")
        : (isZh ? "✔ 当前工作区干净，暂无未提交改动。" : "✔ Working tree clean.");
      return {
        ok: true,
        plainOutput: clean,
        output: picocolors.green(clean),
      };
    }

    let truncated = false;
    if (patch.length > MAX_DIFF_CHARS) {
      patch = patch.slice(0, MAX_DIFF_CHARS);
      truncated = true;
    }

    const headerPlain = staged
      ? (isZh ? "● 暂存区变更摘要" : "● Staged changes")
      : (isZh ? "● 工作区变更摘要" : "● Workspace diff");
    const sectionsPlain = [
      headerPlain,
      status ? `${isZh ? "状态：" : "Status:"}\n${status}` : "",
      stat ? `${isZh ? "统计：" : "Stat:"}\n${stat}` : "",
      patch || "",
      truncated
        ? (isZh
          ? "... (diff 已截断，请指定文件路径查看细节)"
          : "... (diff truncated; pass a file path to inspect details)")
        : "",
    ].filter(Boolean);

    const sectionsColored = [
      picocolors.cyan(headerPlain),
      status ? `${picocolors.bold(isZh ? "状态：" : "Status:")}\n${status}` : "",
      stat ? `${picocolors.bold(isZh ? "统计：" : "Stat:")}\n${stat}` : "",
      patch ? colorizeUnifiedDiff(patch) : "",
      truncated
        ? picocolors.yellow(
          isZh
            ? "... (diff 已截断，请指定文件路径查看细节)"
            : "... (diff truncated; pass a file path to inspect details)",
        )
        : "",
    ].filter(Boolean);

    return {
      ok: true,
      plainOutput: sectionsPlain.join("\n\n"),
      output: sectionsColored.join("\n\n"),
    };
  } catch (error: unknown) {
    const msg = redactSecrets(error instanceof Error ? error.message : String(error));
    const text = isZh ? `✖ 无法读取 Git 差异：${msg}` : `✖ Failed to read git diff: ${msg}`;
    return {
      ok: false,
      plainOutput: text,
      output: picocolors.red(text),
    };
  }
}
