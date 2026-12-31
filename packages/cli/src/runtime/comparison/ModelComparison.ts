import { comparisonBaseline } from "./ComparisonChanges.js";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { WorktreeManager, type WorktreeSession } from "@cobun-oven/sandbox";
import { eventBus } from "@cobun-oven/core";
import { redactSecrets } from "@cobun-oven/shared";

export const CandidateRef = z.strictObject({
  id: z.string().regex(/^integration_cmp_[a-f0-9]{16}_[0-2]$/),
  branch: z.string().regex(/^cobun-wt-[a-zA-Z0-9_-]+$/),
  head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
});
export const Answer = z.object({
  status: z.enum(["completed", "failed", "aborted"]),
  text: z.string().max(1024 * 1024).default(""),
  error: z.object({ message: z.string() }).optional(),
  message: z.string().optional(),
  receipt: z.object({
    cost: z.object({ known: z.boolean(), usd: z.number().nonnegative().nullable() }).optional(),
    verification: z.string().optional(),
    usage: z.object({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      cacheReadTokens: z.number().int().nonnegative(),
    }).optional(),
  }).optional(),
});
export type Result = import("../../workspace-protocol/Comparison.js").Proposal;
type Worker = (model: string, ref: z.infer<typeof CandidateRef>) => Promise<unknown>;

/** Pin one snapshot before starting any model. Save each result before disposing its checkout. */
export async function compareModels(
  root: string,
  models: string[],
  worker: Worker,
  save: (i: number, result: Result) => void,
  signal: AbortSignal,
  pin?: (baseline: string) => void,
) {
  const manager = new WorktreeManager(root);
  if (!manager.hasComparisonBaseline())
    throw Error("Open the Git project root with a committed baseline.");
  const id = "integration_cmp_" + randomBytes(8).toString("hex");
  const sessions: WorktreeSession[] = [];
  const preserve = new Set<WorktreeSession>();
  const progress = (status: string, detail: string) =>
    eventBus.emitEvent("agent_status", { taskId: id, status, detail });
  try {
    for (const [i] of models.entries()) {
      signal.throwIfAborted();
      const first = sessions[0];
      sessions.push(
        manager.createWorktree(
          id + "_" + i,
          first
            ? { baseCommit: first.baselineCommit ?? first.baseCommit }
            : { snapshotWorkingTree: true },
        ),
      );
    }
    if (pin) pin(comparisonBaseline(sessions[0].path, sessions[0].baseCommit!));
    const tasks = sessions.map(async (session, i) => {
      const model = models[i];
      const result: Result = { model, status: "failed", text: "", changes: [] };
      const start = performance.now();
      progress("running", model);
      try {
        signal.throwIfAborted();
        const ref = CandidateRef.parse(manager.identifyWorkspace(session.path));
        const answer = Answer.parse(await worker(model, ref));
        result.status = signal.aborted ? "aborted" : answer.status;
        result.text = redactSecrets(
          [answer.text, answer.error?.message ?? answer.message].filter(Boolean).join("\n"),
        );
        if (answer.receipt?.cost?.known) result.cost = answer.receipt.cost.usd ?? undefined;
        result.verification = answer.receipt?.verification;
        if (answer.receipt?.usage) result.usage = answer.receipt.usage;
      } catch {
        result.status = signal.aborted ? "aborted" : "failed";
        result.text = signal.aborted
          ? "Stopped."
          : "No valid model response. Check model settings.";
      }
      result.elapsedMs = Math.round(performance.now() - start);
      try {
        if (manager.listChangedFiles(session).length) {
          manager.checkpointIntegration(session);
          const workspace = CandidateRef.parse(manager.identifyWorkspace(session.path));
          const snapshot = manager.previewIntegration({
            workspace,
            baseCommit: sessions[0].baseCommit!,
            baselineCommit: sessions[0].baselineCommit,
            destinationRef: sessions[0].destinationRef!,
          });
          result.changes = snapshot.changes.map(change => ({
            ...change,
            file: redactSecrets(change.file),
          }));
          if (result.changes.some(change => !change.patch)) {
            preserve.add(session);
            result.text += "\nIncomplete preview. Retained " + session.branchName;
          }
        }
      } catch {
        result.status = "failed";
        preserve.add(session);
        result.text += "\nCould not safely preview these changes. Retained " + session.branchName;
      }
      try {
        save(i, result);
      } catch (error) {
        preserve.add(session);
        throw error;
      }
      progress(result.status, model);
      return result;
    });
    const settled = await Promise.allSettled(tasks);
    return settled.map(item => {
      if (item.status === "rejected")
        throw Error("Report write failed. Inspect retained worktrees for " + id);
      return item.value;
    });
  } finally {
    for (const session of sessions.reverse()) {
      if (preserve.has(session)) continue;
      try {
        manager.discardWorktree(session);
      } catch {
        eventBus.emitEvent("warning", {
          message: "Check temporary worktree " + session.branchName,
        });
      }
    }
  }
}
