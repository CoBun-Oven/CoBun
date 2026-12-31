import type { StageContinuation } from "./StageContinuation.js";
import type { WorktreeManager, WorktreeSession } from "@cobun-oven/sandbox";
import { generateId } from "@cobun-oven/shared";
import type { AgentLoopRunOutcome } from "../AgentLoop.js";
import { runStage, type Writer, type WriterOptions } from "./WriterStage.js";
import { dependencyStages } from "./AgentTaskGraph.js";
import { ParallelWorkPlanSchema, type ParallelWorkPlan } from "./ParallelWorkPlan.js";
import { errorMessage } from "./ReviewVerdict.js";
type ParallelWorkspacePreparation =
  | { success: true; integration: WorktreeSession }
  | { success: false; outcome: AgentLoopRunOutcome; preserved: boolean };

/** Fork one stage at a time. Preserve a sealed checkpoint if setup fails before dispatch. */
export async function prepareParallelWorkspace(
  options: WriterOptions,
  worktrees: WorktreeManager,
  input: ParallelWorkPlan,
  continuation?: StageContinuation,
): Promise<ParallelWorkspacePreparation> {
  const plan = ParallelWorkPlanSchema.parse(input);
  const { stages } = dependencyStages(plan.tasks);
  await continuation?.start(stages.length);
  const integration = continuation?.integration ?? worktrees.createWorktree(
    generateId("integration").slice(0, 24),
    { snapshotWorkingTree: true },
  );
  const writers: Writer[] = [];
  let cleanup = true;
  let dispatched = false;
  try {
    let baseCommit = continuation?.pinnedHead ?? integration.baselineCommit
      ?? integration.baseCommit;
    for (const [index, stage] of stages.entries()) {
      if (index < (continuation?.completed ?? 0)) continue;
      if (!baseCommit) throw Error("No pinned baseline for writer handoff.");
      const saved = index === continuation?.completed ? continuation.partial : [];
      for (const task of stage) {
        if (saved.includes(task.id)) continue;
        writers.push({
          task,
          session: worktrees.createWorktree(
            task.id.slice(0, 42) + "-" + generateId().slice(0, 16),
            { baseCommit },
          ),
        });
      }
      options.report(
        "  ● Writer stage " + (index + 1) + "/" + stages.length + " with " + writers.length
          + " isolated assignments.",
      );
      continuation?.consume();
      dispatched = true;
      const reusable: Writer[] = [];
      const failure = await runStage(options, worktrees, plan, writers, reusable);
      if (failure) {
        // A partial stage is isolated until the remaining writers and final review succeed.
        if (
          continuation && failure.status === "failed" && (reusable.length || saved.length)
          && options.batches.readyForHandoff && !options.signal?.aborted
        ) {
          await continuation.assertDestinationUnchanged();
          if (reusable.length) {
            const result = worktrees.integrateWorktrees(
              reusable.map(item => item.session),
              integration,
            );
            if (!result.success) {
              cleanup = false;
              options.report(
                "  ⚠ Could not archive verified work. Isolated copies retained for inspection.",
              );
              return { success: false, preserved: true, outcome: failure };
            }
            for (const writer of reusable) writers.splice(writers.indexOf(writer), 1);
            worktrees.checkpointIntegration(integration);
          }
          const ids = [...saved, ...reusable.map(item => item.task.id)];
          const id = continuation.seal(integration, plan, index, ids);
          if (id)
            options.report(
              "  ✔ Saved verified work (" + ids.join(", ") + "). Resume with --multi --resume-run "
                + id,
            );
        }
        return { success: false, preserved: Boolean(continuation?.preserved), outcome: failure };
      }
      const integrated = worktrees.integrateWorktrees(
        writers.map(({ session }) => session),
        integration,
      );
      if (!integrated.success) {
        cleanup = false;
        options.report(
          `  ✖ Parallel integration failed; worktrees were preserved for recovery: ${
            errorMessage(integrated.error || "unknown integration error")
          }`,
        );
        return {
          success: false,
          preserved: true,
          outcome: options.failedOutcome(
            0,
            integrated.error || "Parallel writer integration failed.",
          ),
        };
      }
      if (integrated.error) options.report("  ⚠ " + errorMessage(integrated.error));
      writers.length = 0;
      if (index + 1 < stages.length || continuation?.options.pauseAfterStage === index + 1) {
        baseCommit = worktrees.checkpointIntegration(integration);
        const id = continuation?.seal(integration, plan, index + 1);
        if (id) {
          cleanup = false;
          const message = continuation?.options.preview
            ? "Candidate ready before final review. Inspect with cobun runs preview " + id
            : "Paused after verified stage " + (index + 1)
              + ". Resume with --multi --resume-run " + id + " and the original task.";
          options.report(message);
          return { success: false, preserved: true, outcome: options.abortedOutcome(0, message) };
        }
      }
    }
    if (!continuation?.options.selection) continuation?.consume();
    cleanup = false;
    options.report(
      "  ✔ Integrated " + plan.tasks.length + " writer deltas into one review worktree.",
    );
    return { success: true, integration };
  } catch (error) {
    if (!dispatched) throw error;
    return {
      success: false,
      preserved: !cleanup,
      outcome: options.failedOutcome(0, errorMessage(error)),
    };
  } finally {
    if (cleanup)
      options.batches.afterDrain(() => {
        for (const { session } of writers) {
          try {
            worktrees.discardWorktree(session);
          } catch {
            // Best-effort cleanup after a rejected writer result.
          }
        }
        if (continuation?.preserved) return;
        try {
          worktrees.discardWorktree(integration);
        } catch {
          // Best-effort cleanup after a rejected writer result.
        }
      });
  }
}
