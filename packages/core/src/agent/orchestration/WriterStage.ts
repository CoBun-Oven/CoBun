import type { WorktreeManager, WorktreeSession } from "@cobun-oven/sandbox";
import { VerificationWorkspace } from "../../verification/VerificationWorkspace.js";
import type { AgentLoopRunOutcome } from "../AgentLoop.js";
import type { AgentBatch } from "./AgentBatch.js";
import { agentOwnershipScopeContains } from "./AgentOwnership.js";
import type { ParallelWorkPlan, ParallelWriterTask } from "./ParallelWorkPlan.js";
import { errorMessage } from "./ReviewVerdict.js";

export interface WriterRepair {
  remainingUsd: number;
  feedback: string;
}

export interface WriterOptions {
  batches: AgentBatch;
  maxConcurrency: number;
  timeoutMs: number;
  repairBudgetUsd?: number;
  signal?: AbortSignal;
  write: (
    cwd: string,
    plan: ParallelWorkPlan,
    task: ParallelWriterTask,
    signal: AbortSignal,
    repair?: WriterRepair,
  ) => Promise<AgentLoopRunOutcome>;
  report: (text: string) => void;
  failedOutcome: (attempt: number, message: string) => AgentLoopRunOutcome;
  abortedOutcome: (attempt: number, message: string) => AgentLoopRunOutcome;
}
export interface Writer {
  task: ParallelWriterTask;
  session: WorktreeSession;
}

/** A failing assertion can be repaired once in place. Unknown effects and charges cannot be replayed. */
function repairRequest(result: AgentLoopRunOutcome, limit: number): WriterRepair | undefined {
  const receipt = result.receipt;
  if (
    result.status !== "failed" || result.error.code !== "verification_failed"
    || receipt?.verification !== "failed" || receipt.autoCommit
    || !receipt.cost.known || receipt.cost.usd === null || receipt.cost.usd < 0
  ) return;
  // Receipts round to six places. Reserve the last microdollar rather than overspend.
  const remainingUsd = limit - receipt.cost.usd - 0.000001;
  if (Number.isFinite(remainingUsd) && remainingUsd > 0)
    return { remainingUsd, feedback: errorMessage(result.error.message).slice(0, 1000) };
}

function checkDelta(manager: WorktreeManager, writer: Writer, result: AgentLoopRunOutcome) {
  const { task, session } = writer;
  const changed = manager.listChangedFiles(session);
  const outside = changed.filter(file =>
    !task.scopes.some(scope => agentOwnershipScopeContains(scope, file))
  );
  if (outside.length) return "modified files outside its ownership: " + outside.join(", ");
  if (!changed.length && result.status === "completed")
    return "completed without producing its assigned change.";
  // The inner repair loop can roll back its last checkpoint before returning a failure.
  if (
    !changed.length
    && !result.receipt?.modifiedFiles.some(file =>
      task.scopes.some(scope => agentOwnershipScopeContains(scope, file))
    )
  ) return "has no scoped edit to repair.";
  const observed = new Set(result.receipt?.modifiedFiles);
  if (changed.some(file => !observed.has(file)))
    return "has changes not recorded in its verification receipt.";
}

/** Reuse successful siblings. No dependent or merge sees a stage until all receipts are current. */
export async function runStage(
  options: WriterOptions,
  worktrees: WorktreeManager,
  plan: ParallelWorkPlan,
  writers: Writer[],
  reusable: Writer[] = [],
): Promise<AgentLoopRunOutcome | undefined> {
  let failure: AgentLoopRunOutcome | undefined;
  const verified = new Map<Writer, string>();
  let pending: { writer: Writer; repair?: WriterRepair }[] = writers.map(writer => ({ writer }));
  const stopped = () => options.abortedOutcome(0, "Writer batch stopped before handoff.");
  while (pending.length) {
    if (!options.batches.readyForHandoff) return stopped();
    const results = await options.batches.run(
      options.maxConcurrency,
      pending.map(({ writer: { task, session }, repair }) => ({
        id: task.id,
        timeoutMs: options.timeoutMs,
        access: { mode: "write", scopes: task.scopes },
        run: signal => options.write(session.path, plan, task, signal, repair),
      })),
    );
    const next: typeof pending = [];
    for (const [index, result] of results.entries()) {
      if (result.status !== "completed")
        return result.status === "aborted"
          ? options.abortedOutcome(0, result.error.message)
          : options.failedOutcome(0, result.error.message);
      const { writer, repair } = pending[index];
      const value = result.value;
      const retry = !repair && repairRequest(value, options.repairBudgetUsd ?? 0);
      if (value.status !== "completed" && !retry) {
        // A terminal, settled writer failure must not hide later successful siblings.
        if (
          value.status !== "failed" || !value.receipt?.cost.known
          || value.receipt.cost.usd === null || value.receipt.autoCommit
        )
          return value;
        failure ??= value;
        continue;
      }
      const problem = checkDelta(worktrees, writer, value);
      const label = "Writer " + writer.task.id + " ";
      if (problem) return options.failedOutcome(0, label + problem);
      if (retry) {
        next.push({ writer, repair: retry });
        continue;
      }
      const receipt = value.receipt;
      if (
        receipt?.verification !== "passed" || !receipt.workspaceDigest
        || receipt.delivery?.outstanding.length
      )
        return options.failedOutcome(
          0,
          label + "must verify its changes and outstanding deliveries before handoff.",
        );
      verified.set(writer, receipt.workspaceDigest);
    }
    if (failure) break;
    pending = next;
    if (next.length)
      options.report(
        "  ● Repairing failed writers only: " + next.map(item => item.writer.task.id).join(", "),
      );
  }
  if (!options.batches.readyForHandoff) return stopped();
  for (const [writer, digest] of verified) {
    worktrees.pinWriter(writer.session);
    const current = await new VerificationWorkspace().capture(
      writer.session.path,
      [],
      options.signal,
    );
    if (!options.batches.readyForHandoff || options.signal?.aborted) return stopped();
    if ("error" in current || current.digest !== digest)
      return options.failedOutcome(
        0,
        "Writer " + writer.task.id + " changed after verification. Handoff refused.",
      );
  }
  if (failure) reusable.push(...verified.keys());
  return failure;
}
