import type { CoBunMessage } from "@cobun-oven/model-providers";
import { isTaskInstructionMessage } from "./MessageBuilder.js";

/** Derive routing evidence from the active instruction and its subsequent file calls. */
export function getTurnRoutingContext(history: readonly CoBunMessage[], task: string) {
  let start = history.length - 1;
  while (start >= 0 && !isTaskInstructionMessage(history[start])) start--;
  const instruction = history[start];
  const query = instruction?.content.filter(block => block.type === "text")
    .map(block => block.text).join("\n") || task;
  const last = history.at(-1);
  const repairTurn = last?.role === "user"
    && last.content.some(block =>
      block.type === "text" && block.text.includes("[Verification Failed]")
    );
  let hasWrittenFiles = false;
  const paths = new Set<string>();
  for (let i = Math.max(0, start); i < history.length; i++) {
    const message = history[i];
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      if (
        block.type !== "tool_call"
        || !["write_file", "edit_file", "apply_patch"].includes(block.toolCall.name)
      ) continue;
      hasWrittenFiles = true;
      try {
        const input: unknown = JSON.parse(block.toolCall.arguments);
        if (
          input && typeof input === "object" && "path" in input && typeof input.path === "string"
          && input.path
        ) paths.add(input.path);
      } catch {
        // An attempted write still contributes to the model lane when its arguments are incomplete.
      }
    }
  }
  return { query: query.toLowerCase(), repairTurn, hasWrittenFiles, affectedFileCount: paths.size };
}
