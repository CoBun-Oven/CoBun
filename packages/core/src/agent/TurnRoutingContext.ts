import type { CoBunMessage } from "@cobun-oven/model-providers";
import {
  countRepairAttemptsForCurrentTask,
  isVerificationFeedback,
} from "../verification/RepairBudget.js";
import { editTargetPaths, isFileMutationTool } from "./AgentAudit.js";
import { currentTaskInstructions } from "./MessageBuilder.js";

/** Derive routing evidence from the active instruction and its subsequent file calls. */
export function getTurnRoutingContext(
  history: readonly CoBunMessage[],
  task: string,
  modifiedFiles: readonly string[] = [],
) {
  const instructions = currentTaskInstructions(history);
  const root = instructions[0];
  const start = root ? history.lastIndexOf(root) : 0;
  const text = (message?: CoBunMessage) =>
    message?.content.filter(block => block.type === "text")
      .map(block => block.text).join("\n").trim();
  const query = instructions.map(text).filter(Boolean).join("\n") || task;
  const verificationFailureCount = Math.min(1000, countRepairAttemptsForCurrentTask(history));
  const last = history.at(-1);
  const repairTurn = Boolean(last && isVerificationFeedback(last));
  let hasWrittenFiles = modifiedFiles.length > 0;
  const paths = new Set(modifiedFiles);
  for (let i = start; i < history.length; i++) {
    const message = history[i];
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      if (
        block.type !== "tool_call"
        || !isFileMutationTool(block.toolCall.name)
      ) continue;
      hasWrittenFiles = true;
      try {
        const input: unknown = JSON.parse(block.toolCall.arguments);
        if (input && typeof input === "object" && !Array.isArray(input)) {
          for (const path of editTargetPaths(block.toolCall.name, input as Record<string, unknown>))
            paths.add(path);
        }
      } catch {
        // An attempted write still contributes to the model lane when its arguments are incomplete.
      }
    }
  }
  return {
    query,
    repairTurn,
    verificationFailureCount,
    hasWrittenFiles,
    affectedFileCount: Math.min(100_000, paths.size),
  };
}
