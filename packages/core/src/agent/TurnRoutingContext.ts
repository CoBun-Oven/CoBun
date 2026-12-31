import { normalize } from "node:path";
import type { CoBunMessage, CoBunToolCall } from "@cobun-oven/model-providers";
import {
  countRepairAttemptsForCurrentTask,
  isVerificationFeedback,
} from "../verification/RepairBudget.js";
import { editTargetPaths, isFileMutationTool } from "./AgentAudit.js";
import { currentTaskInstructions } from "./MessageBuilder.js";

// Keep only derived paths, never the parsed file contents. Recompute on in-place edits.
const editHistory = new WeakMap<CoBunToolCall, {
  name: string;
  args: string;
  paths: string[];
}>();

function routingPaths(call: CoBunToolCall): string[] {
  const { name, arguments: args } = call;
  const prior = editHistory.get(call);
  if (prior && prior.name === name && prior.args === args) return prior.paths;
  try {
    const input: unknown = JSON.parse(args);
    if (input && typeof input === "object" && !Array.isArray(input)) {
      const paths = editTargetPaths(name, input as Record<string, unknown>).map(path =>
        normalize(path)
      );
      if (paths.length <= 64) editHistory.set(call, { name, args, paths });
      return paths;
    }
  } catch {
    // An attempted write still contributes to the model lane when its arguments are incomplete.
  }
  return [];
}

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
  const paths = new Set(modifiedFiles.map(path => normalize(path)));
  for (let i = start; i < history.length; i++) {
    const message = history[i];
    if (message.role !== "assistant") continue;
    const skipped = new Map<string, string>();
    for (let j = i + 1; history[j]?.role === "tool"; j++) {
      for (const result of history[j].content) {
        if (result.type === "tool_result" && result.toolResult.recovery === "not_started")
          skipped.set(result.toolResult.toolCallId, result.toolResult.name);
      }
    }
    for (const block of message.content) {
      if (
        block.type !== "tool_call"
        || skipped.get(block.toolCall.id) === block.toolCall.name
        || !isFileMutationTool(block.toolCall.name)
      ) continue;
      hasWrittenFiles = true;
      for (const path of routingPaths(block.toolCall)) paths.add(path);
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
