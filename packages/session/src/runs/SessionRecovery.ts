import { recoverToolHistory } from "../history/ToolHistoryRecovery.js";
import type { SessionHistory } from "../history/SessionHistory.js";
import type { SessionRunState } from "./SessionRunState.js";
import { queueTextRevision, type SessionInputQueue } from "./SessionInputQueue.js";
import {
  SessionRecoveryReportSchema,
  type SessionRecoveryReport,
  type TaskPlan,
  type StoredHistoryMessage,
  type QueuedAgentInput,
} from "../types.js";

type RecoveryStore =
  & Pick<SessionHistory, "recoverStreamingReply" | "getHistory" | "saveHistory">
  & Pick<SessionRunState, "getRunJournal" | "saveRunJournal" | "getTaskPlan" | "saveTaskPlan">;
type RecoveryQueue = Pick<SessionInputQueue, "headers" | "reconcileCommitted">;

/** Repair one already-owned session. The caller publishes the active session only after success. */
export function recoverSession(store: RecoveryStore, id: string, queue: RecoveryQueue) {
  const previousRun = store.getRunJournal(id);
  const recoverable = previousRun?.state === "running"
    || previousRun?.state === "awaiting_approval"
    || previousRun?.state === "verifying";
  const recoveredAt = new Date().toISOString();
  // Check all versioned inputs before applying repairs. The run marker commits last.
  const plan = store.getTaskPlan(id);
  const queued = queue.headers();
  store.recoverStreamingReply(id);
  const { history, repairedToolCalls } = recoverToolHistory(
    store.getHistory(id),
    recoveredAt,
    previousRun,
  );
  if (repairedToolCalls > 0) store.saveHistory(id, history);
  if (queued.length) reconcileAcceptedInputs(queue, history, queued);
  let report: SessionRecoveryReport | undefined;
  if ((recoverable || repairedToolCalls > 0) && previousRun) {
    const resetPlanItems = resetInterruptedPlanItems(store, plan, recoveredAt);
    const recoveryCount = previousRun.recoveryCount + 1;
    store.saveRunJournal(id, {
      ...previousRun,
      state: "interrupted",
      phase: previousRun.phase === "instruction_prepared"
        ? previousRun.phase
        : `Recovered after interruption during ${previousRun.phase}`.slice(0, 200),
      activeToolCallId: undefined,
      serialToolMessageId: undefined,
      toolDispatch: undefined,
      updatedAt: recoveredAt,
      recoveryCount,
    });
    report = SessionRecoveryReportSchema.parse({
      sessionId: id,
      previousState: previousRun.state,
      previousPhase: previousRun.phase,
      attempt: previousRun.attempt,
      recoveryCount,
      repairedToolCalls,
      resetPlanItems,
      recoveredAt,
    });
  }

  return { report, recoverable };
}

/** A crash after history commit can leave an already accepted input in the queue. */
function reconcileAcceptedInputs(
  queue: RecoveryQueue,
  history: StoredHistoryMessage[],
  items: Pick<QueuedAgentInput, "id">[],
): void {
  const pending = new Set(items.map(item => item.id));
  const accepted = new Map<string, string>();
  for (const message of history) {
    const { kind, queueId, queueRevision } = message.metadata ?? {};
    if (
      message.role !== "user" || (kind !== "mid_turn_interjection" && kind !== "queued_follow_up")
      || typeof queueId !== "string" || !pending.has(queueId)
    ) continue;
    // Older sessions only persisted the original text block and queue ID.
    const text = message.content.find(block => block.type === "text");
    if (typeof queueRevision === "string") accepted.set(queueId, queueRevision);
    else if (text?.type === "text") accepted.set(queueId, queueTextRevision(text.text));
  }
  queue.reconcileCommitted(accepted);
}

function resetInterruptedPlanItems(
  store: RecoveryStore,
  plan: TaskPlan | undefined,
  recoveredAt: string,
): number {
  if (!plan) return 0;
  let resetPlanItems = 0;
  const items = plan.items.map((item) => {
    if (item.status !== "in_progress") return item;
    resetPlanItems++;
    return { ...item, status: "pending" as const, updatedAt: recoveredAt };
  });
  if (resetPlanItems > 0) {
    store.saveTaskPlan(plan.sessionId, { ...plan, items, updatedAt: recoveredAt });
  }
  return resetPlanItems;
}
