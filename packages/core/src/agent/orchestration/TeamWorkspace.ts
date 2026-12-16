import { existsSync, statSync } from "node:fs";
import type { AgentProfile } from "@cobun-oven/config";
import type { WorktreeManager, WorktreeSession } from "@cobun-oven/sandbox";
import { generateId } from "@cobun-oven/shared";
import type { AgentLoopRunOutcome } from "../AgentLoop.js";
import type { WriterOptions } from "./WriterStage.js";
import type { StageContinuation } from "./StageContinuation.js";
import type { ParallelWorkPlan } from "./ParallelWorkPlan.js";
import { prepareParallelWorkspace } from "./ParallelWorkspace.js";
import { errorMessage } from "./ReviewVerdict.js";

/** Keep writer isolation independent of how many assignments can run at once. */
export async function prepareTeamWorkspace(
  worktrees: WorktreeManager,
  profile: AgentProfile | undefined,
  plan: ParallelWorkPlan | undefined,
  continuation: StageContinuation,
  options: WriterOptions,
): Promise<
  { worktree?: WorktreeSession; parallelPrepared: boolean } | { outcome: AgentLoopRunOutcome }
> {
  const staged = !!continuation.options.mission || !!continuation.integration
    || continuation.options.pauseAfterStage !== undefined;
  const multiWriter = plan && (plan.tasks.length > 1 || !!continuation.options.mission);
  const required = staged || multiWriter || profile?.isolation === "worktree";
  if (staged && !multiWriter)
    throw Error(
      "Stage control requires a multi-writer plan. A mission also accepts one structured assignment.",
    );
  let worktree: WorktreeSession | undefined;
  let parallelPrepared = false;
  try {
    if (!worktrees.isGitRepo())
      throw Error(
        multiWriter ? "Multiple writers require isolated Git worktrees." : "Git is unavailable.",
      );
    if (multiWriter) {
      const prepared = await prepareParallelWorkspace(options, worktrees, plan, continuation);
      if (!prepared.success) return prepared;
      worktree = prepared.integration;
      parallelPrepared = true;
    } else {
      worktree = worktrees.createWorktree(generateId("wt").slice(0, 12), {
        snapshotWorkingTree: true,
      });
    }
    if (!existsSync(worktree.path) || !statSync(worktree.path).isDirectory())
      throw Error("Missing isolated worktree.");
    options.report(
      (parallelPrepared
        ? "  ● Reviewing the combined parallel implementation in: "
        : "  ● Running Coder and Reviewer in isolated git worktree: ") + worktree.path,
    );
    return { worktree, parallelPrepared };
  } catch (error) {
    if (required || parallelPrepared || continuation.preserved || options.signal?.aborted)
      throw error;
    if (worktree) worktrees.discardWorktree(worktree);
    options.report(
      "  ⚠️ Worktree unavailable; falling back to the main workspace: " + errorMessage(error),
    );
    return { parallelPrepared: false };
  }
}
