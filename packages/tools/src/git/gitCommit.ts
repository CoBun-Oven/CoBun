import { z } from "zod";
import { execa } from "execa";
import { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { HIDDEN_CHILD_PROCESS_OPTIONS, redactSecrets } from "@cobun-oven/shared";
import { buildToolChildEnvironment } from "../runtime/toolEnvironment.js";

export const GitCommitInputSchema = z.object({
  message: z.string().trim().min(1).max(1000).optional(),
});

export type GitCommitInput = z.infer<typeof GitCommitInputSchema>;

export class GitCommitTool implements CoBunTool<GitCommitInput, string> {
  name = "git_commit";
  description = "Commit current staged changes in the git repository.";
  inputSchema = GitCommitInputSchema;
  risk = "execute" as const;

  async execute(
    input: GitCommitInput,
    ctx: ToolContext,
  ): Promise<ToolResult<string>> {
    try {
      const commitMessage = input.message || "chore: update workspace";
      const { stdout } = await execa("git", ["commit", "-m", commitMessage], {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        cwd: ctx.cwd,
        env: buildToolChildEnvironment(ctx),
        extendEnv: false,
        signal: ctx.abortSignal,
      });
      return {
        ok: true,
        data: redactSecrets(stdout),
        display: `Staged changes committed:\n${redactSecrets(stdout)}`,
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: `Git commit failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}
