import { randomUUID } from "node:crypto";
import type { RunJournal, StoredHistoryMessage } from "../types.js";

/** Repair missing replies at each exchange boundary; never replay a tool or invent success. */
export function recoverToolHistory(
  source: readonly StoredHistoryMessage[],
  recoveredAt: string,
  journal?: Pick<RunJournal, "serialToolMessageId" | "activeToolCallId" | "toolDispatch">,
): { history: StoredHistoryMessage[]; repairedToolCalls: number } {
  const history: StoredHistoryMessage[] = [];
  const pending = new Map<string, string>();
  let repairedToolCalls = 0;
  let exchangeStart = -1;
  const unstarted = new Set<string>();
  const closePending = () => {
    if (pending.size === 0) return;
    repairedToolCalls += pending.size;
    const repaired = Array.from(pending, ([toolCallId, name]) => ({
      type: "tool_result" as const,
      toolResult: {
        toolCallId,
        name,
        content: unstarted.has(toolCallId)
          ? "This queued call was not dispatched before the interruption."
          : "CoBun was interrupted before this tool result was durably recorded. The tool was not replayed because it may have had side effects. Inspect the workspace before retrying.",
        isError: true,
        recovery: unstarted.has(toolCallId)
          ? "not_started" as const
          : "execution_unknown" as const,
      },
    }));
    if (!mergePartialReply(history, exchangeStart, repaired)) {
      history.push({
        id: `msg_recovery_${randomUUID()}`,
        role: "tool",
        createdAt: recoveredAt,
        content: repaired,
        metadata: { kind: "crash_recovery" },
      });
    }
    pending.clear();
  };
  const dispatch = journal?.toolDispatch
    ?? (journal?.serialToolMessageId && journal.activeToolCallId
      ? { messageId: journal.serialToolMessageId, throughCallId: journal.activeToolCallId }
      : undefined);
  for (const message of source) {
    if (message.role !== "tool") {
      closePending();
      unstarted.clear();
      exchangeStart = history.length;
    }
    const matchedBatch = dispatch?.messageId === message.id;
    let pastDispatch = matchedBatch && dispatch.throughCallId === undefined;
    history.push(message);
    for (const block of message.content) {
      if (message.role === "assistant" && block.type === "tool_call") {
        pending.set(block.toolCall.id, block.toolCall.name);
        if (matchedBatch) {
          if (pastDispatch) unstarted.add(block.toolCall.id);
          if (block.toolCall.id === dispatch.throughCallId) pastDispatch = true;
        }
      } else if (message.role === "tool" && block.type === "tool_result")
        pending.delete(block.toolResult.toolCallId);
    }
  }
  closePending();
  return { history, repairedToolCalls };
}

/** Restore the original call order in a partial tool message, retaining its identity and saved results. */
function mergePartialReply(
  history: StoredHistoryMessage[],
  start: number,
  repaired: Extract<StoredHistoryMessage["content"][number], { type: "tool_result" }>[],
): boolean {
  if (start < 0 || history.length !== start + 2) return false;
  const assistant = history[start], partial = history[start + 1];
  if (assistant.role !== "assistant" || partial.role !== "tool") return false;
  const calls = assistant.content.filter(block => block.type === "tool_call");
  const results = new Map(repaired.map(block => [block.toolResult.toolCallId, block]));
  for (const block of partial.content) {
    if (block.type !== "tool_result" || results.has(block.toolResult.toolCallId)) return false;
    results.set(block.toolResult.toolCallId, block);
  }
  if (results.size !== calls.length) return false;
  const ordered = [];
  for (const { toolCall } of calls) {
    const result = results.get(toolCall.id);
    if (!result) return false;
    ordered.push(result);
    results.delete(toolCall.id);
  }
  history[start + 1] = { ...partial, content: ordered };
  return true;
}
