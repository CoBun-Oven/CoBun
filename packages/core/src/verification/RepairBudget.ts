import type { CoBunMessage } from "@cobun-oven/model-providers";
import { latestTaskRoot } from "../agent/MessageBuilder.js";

/** Generated feedback has a reserved message ID, including transcripts from older releases. */
export function isVerificationFeedback(message: CoBunMessage): boolean {
  return message.role === "user" && message.id.startsWith("msg_validation_err_");
}

export function archivedRepairAttempts(instruction: CoBunMessage): number {
  const count = instruction.metadata?.compactedRepairAttempts;
  if (count === undefined) return 0;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
    throw Error("Invalid saved verification repair count.");
  return count;
}

/** Count only feedback belonging to this instruction, including feedback removed during compaction. */
export function countRepairAttemptsForCurrentTask(history: readonly CoBunMessage[]): number {
  const root = latestTaskRoot(history);
  let attempts = root ? archivedRepairAttempts(root) : 0;
  for (let i = root ? history.indexOf(root) + 1 : 0; i < history.length; i++) {
    if (isVerificationFeedback(history[i])) attempts++;
  }
  return attempts;
}
