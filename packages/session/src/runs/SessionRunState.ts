import { join } from "node:path";
import { RunJournalSchema, TaskPlanSchema, type RunJournal, type TaskPlan } from "../types.js";
import { writeSessionSnapshot } from "../storage/SessionSnapshot.js";
import type { SessionStorage } from "../storage/SessionStorage.js";

export type RunStateOptions = Pick<
  Partial<RunJournal>,
  "attempt" | "activeToolCallId" | "instructionId" | "serialToolMessageId" | "toolDispatch"
>;

/** Own the run and plan snapshots. A transition reads and writes under a single writer lease. */
export class SessionRunState {
  constructor(private readonly storage: SessionStorage) {}
  public transition(
    id: string,
    state: RunJournal["state"],
    phase: string,
    options: RunStateOptions,
  ): RunJournal {
    return this.storage.ownership.withSessionOwnership(id, () => {
      const previous = this.getRunJournal(id);
      const now = new Date().toISOString();
      const initializesInstruction = phase === "initializing" || phase === "instruction_prepared";
      const startsNewRun = state === "running"
        && initializesInstruction
        && (!previous
          || ["completed", "failed", "aborted", "interrupted"].includes(
            previous.state,
          ));
      return this.saveRunJournal(id, {
        schemaVersion: 1,
        sessionId: id,
        state,
        phase,
        attempt: options.attempt ?? previous?.attempt ?? 0,
        activeToolCallId: options.activeToolCallId,
        serialToolMessageId: options.serialToolMessageId,
        toolDispatch: options.toolDispatch,
        instructionId: initializesInstruction ? options.instructionId : previous?.instructionId,
        startedAt: startsNewRun ? now : previous?.startedAt || now,
        updatedAt: now,
        recoveryCount: previous?.recoveryCount || 0,
      });
    });
  }

  public saveRunJournal(id: string, journal: RunJournal): RunJournal {
    const validated = RunJournalSchema.parse({ ...journal, sessionId: id });
    this.storage.write(
      id,
      dir => writeSessionSnapshot(join(dir, "run.json"), validated, RunJournalSchema),
    );
    return validated;
  }
  public getRunJournal(id: string): RunJournal | undefined {
    return this.storage.read(id, "run.json", RunJournalSchema, value => value.sessionId);
  }
  public saveTaskPlan(id: string, plan: unknown): TaskPlan {
    const validated = TaskPlanSchema.parse({
      ...(typeof plan === "object" && plan !== null ? plan : {}),
      sessionId: id,
    });
    this.storage.write(
      id,
      dir => writeSessionSnapshot(join(dir, "plan.json"), validated, TaskPlanSchema),
    );
    return validated;
  }
  public getTaskPlan(id: string): TaskPlan | undefined {
    return this.storage.read(id, "plan.json", TaskPlanSchema, value => value.sessionId);
  }
}
