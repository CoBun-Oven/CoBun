import { z } from "zod";
import { execa } from "execa";
import { HIDDEN_CHILD_PROCESS_OPTIONS, LogTruncator, redactSecrets } from "@cobun-oven/shared";
import { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { buildToolChildEnvironment } from "../runtime/toolEnvironment.js";

export const GitDiffInputSchema = z.object({
  staged: z.boolean().optional(),
});

export type GitDiffInput = z.infer<typeof GitDiffInputSchema>;

export class GitDiffTool implements CoBunTool<GitDiffInput, string> {
  name = "git_diff";
  description = "Show working tree diff or staged diff in the git repository.";
  inputSchema = GitDiffInputSchema;
  risk = "read" as const;
  execution = {
    version: 2,
    readOnly: true,
    idempotent: true,
    concurrency: "parallel",
    cancellation: "cooperative",
    timeoutMs: 120_000,
    outputSchema: z.string(),
  } as const;

  async execute(
    input: GitDiffInput,
    ctx: ToolContext,
  ): Promise<ToolResult<string>> {
    try {
      const args = [
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
      ];
      if (input.staged) {
        args.push("--staged");
      }

      const { stdout } = await execa("git", args, {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        cwd: ctx.cwd,
        env: buildToolChildEnvironment(ctx),
        extendEnv: false,
        signal: ctx.abortSignal,
      });
      const bounded = redactSecrets(LogTruncator.truncate(stdout, 300, 40000));
      return {
        ok: true,
        data: bounded,
        display: bounded || "No changes detected in git workspace.",
        metadata: {
          truncated: bounded.length !== stdout.length,
          outputChars: stdout.length,
        },
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: `Git diff failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}
