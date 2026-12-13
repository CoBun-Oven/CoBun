import type { SessionManager } from "@cobun-oven/session";
import type { AgentState } from "./AgentState.js";
import { latestTaskRoot, MessageBuilder } from "./MessageBuilder.js";

/** Binds one external job to a durable user message while CoBun owns its session. */
export interface AgentInstructionLaunch {
  reserve(
    sessionId: string,
    historyRevision: string,
  ): { instructionId: string; historyRevision: string };
  confirm(sessionId: string, instructionId: string): void;
}

/** A bound first run can still owe its initial hooks after an acknowledgement was lost. */
export function isPreparedNewSession(manager: SessionManager, state: AgentState): boolean {
  const journal = manager.getRunJournal();
  return state.history.length === 1 && journal?.instructionId === state.history[0]?.id
    && journal?.phase === "instruction_prepared";
}

/** Recover either side of the history/journal write before allowing the first provider or hook call. */
export function prepareAgentInstruction(
  launch: AgentInstructionLaunch,
  manager: SessionManager,
  state: AgentState,
  task: string,
) {
  const revision = manager.getSessionStore().getHistoryRevision(state.sessionId);
  if (!revision) throw Error("Cannot identify the current session history for this daemon task.");
  const reservation = launch.reserve(state.sessionId, revision);
  const { instructionId } = reservation;
  const existing = state.history.find(message => message.id === instructionId);
  if (existing) {
    if (
      latestTaskRoot(state.history) !== existing || existing.content.length !== 1
      || existing.content[0]?.type !== "text" || existing.content[0].text !== task
    )
      throw Error(
        "The reserved instruction changed or the session advanced during daemon startup.",
      );
    if (manager.getRunJournal()?.instructionId === instructionId) {
      // Another client may already have continued this exact instruction during downtime.
      launch.confirm(state.sessionId, instructionId);
      return {
        newSession: isPreparedNewSession(manager, state),
        resumeInstructionId: instructionId,
      };
    }
    if (existing !== state.history.at(-1))
      throw Error("The session advanced before the daemon launch journal was committed.");
  } else {
    if (revision !== reservation.historyRevision)
      throw Error("The session changed before the reserved daemon instruction was saved.");
    state.history.push({ ...MessageBuilder.userTurn(task, []), id: instructionId });
    manager.saveHistory(state.history);
  }
  state.task = task;
  manager.setRunState("running", "instruction_prepared", { instructionId, attempt: 0 });
  launch.confirm(state.sessionId, instructionId);
  return { newSession: state.history.length === 1, resumeInstructionId: undefined };
}
