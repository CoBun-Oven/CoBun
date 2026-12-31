import { createHash } from "node:crypto";
import type { CoBunMessage, CoBunToolCall } from "@cobun-oven/model-providers";
import {
  ReadFileInputSchema,
  GrepInputSchema,
  SearchSymbolsInputSchema,
  FindSymbolReferencesInputSchema,
  GlobInputSchema,
  ListFilesInputSchema,
} from "@cobun-oven/tools";
import { withProjectMemory } from "../memory/MemoryProjection.js";
import { workspaceEditPath } from "./AgentRunEvidence.js";
import {
  latestTaskRoot,
  startsTaskInstruction,
  projectInterruptedReplies,
} from "./MessageBuilder.js";

const localReads = new Set([
  "read_file",
  "grep",
  "list_files",
  "glob",
  "search_symbols",
  "find_symbol_references",
]);
const MAX_PERIOD = 4;
const PAUSE_AFTER = 8;
const FAILED_EDIT_LIMIT = 5;
const localEdits = new Set(["write_file", "edit_file", "apply_patch"]);

/** Detect repeated unchanged local reads, including cycles broken only by failed edits.
 * Keep bounded fingerprints and clear them on any successful edit or unrelated tool.
 */
export class ReadCycleGuard {
  private readonly recent: string[] = [];
  private batch?: { remaining: number; fingerprints: string[]; failedEdit?: boolean };
  private stalled?: string;
  public get pauseReason() {
    return this.stalled;
  }
  public reset() {
    this.recent.length = 0;
    this.stalled = undefined;
    this.batch = undefined;
  }
  public begin(calls: readonly CoBunToolCall[]) {
    if (this.batch) this.reset();
    this.stalled = undefined;
    if (
      !calls.length || !calls.every(call => localReads.has(call.name) || localEdits.has(call.name))
    ) return this.reset();
    this.batch = { remaining: calls.length, fingerprints: [] };
  }
  public observe(signature: string, content?: string, operation?: { name: string; ok: boolean }) {
    const batch = this.batch;
    if (!batch) return;
    const edit = operation && localEdits.has(operation.name);
    if (edit && operation.ok) return this.reset();
    if (content === undefined || incomplete(content))
      return this.reset();
    if (edit) batch.failedEdit = true;
    batch.fingerprints.push(
      createHash("sha256").update(signature).update("\0").update(content).digest("hex"),
    );
    if (--batch.remaining) return;
    this.batch = undefined;
    this.recent.push(
      (batch.failedEdit ? "edit:" : "read:")
        + createHash("sha256").update(batch.fingerprints.sort().join("")).digest("hex"),
    );
    if (this.recent.length > MAX_PERIOD * PAUSE_AFTER) this.recent.shift();
    const end = this.recent.length;
    for (let period = 1; period <= MAX_PERIOD && period * 3 <= end; period++) {
      let matched = period;
      while (
        matched < end && this.recent[end - matched - 1] === this.recent[end - matched - 1 + period]
      ) matched++;
      if (matched < period * 3) continue;
      const count = Math.floor(matched / period);
      const failedEdit = this.recent.slice(-period).some(key => key.startsWith("edit:"));
      // Consecutive single failures already have their own guard.
      if (failedEdit && (!batch.failedEdit || (period === 1 && batch.fingerprints.length === 1)))
        break;
      const limit = failedEdit ? FAILED_EDIT_LIMIT : PAUSE_AFTER;
      if (count >= limit)
        this.stalled = failedEdit
          ? "Paused after five identical cycles with a failed edit. Check the target and the latest file contents before continuing."
          : "Paused after " + limit
            + " unchanged local read cycles. Resume to continue from the saved tool results.";
      if ((failedEdit || matched % period === 0) && (count === 3 || count === 5 || count === 7))
        return { period, count, limit, failedEdit };
      break;
    }
  }
}

/** Rank existing preferences from recent successful local reads, never from file contents. */
export function recentReadPaths(history: readonly CoBunMessage[], cwd: string): string[] {
  const paths = new Set<string>();
  const completed = new Set<string>();
  // A provider may reuse tool IDs in another batch. Pair results only with the preceding calls.
  for (let i = history.length - 1; i >= Math.max(0, history.length - 64); i--) {
    const message = history[i];
    if (startsTaskInstruction(message)) break;
    if (message.role === "tool") {
      for (const block of message.content) {
        if (block.type !== "tool_result") continue;
        const result = block.toolResult;
        if (result.name === "read_file" && !result.isError && !result.recovery)
          completed.add(result.toolCallId);
      }
      continue;
    }
    if (message.role === "assistant" && completed.size) {
      for (const block of message.content) {
        if (block.type !== "tool_call") continue;
        const call = block.toolCall;
        if (
          call.name !== "read_file" || !completed.delete(call.id) || call.arguments.length > 16384
        ) continue;
        try {
          const input = ReadFileInputSchema.safeParse(JSON.parse(call.arguments)).data;
          if (!input || input.path.startsWith("skill://")) continue;
          const path = workspaceEditPath(cwd, input.path);
          if (path) paths.add(path);
          if (paths.size === 8) return [...paths];
        } catch {
          // A malformed historical call cannot provide a scope hint.
        }
      }
    }
    completed.clear();
  }
  return [...paths];
}

const querySchemas = new Map<
  string,
  { safeParse(value: unknown): { success: boolean; data?: unknown } }
>(
  [
    ["list_files", ListFilesInputSchema.strict()],
    ["glob", GlobInputSchema.strict()],
    ["search_symbols", SearchSymbolsInputSchema.strict()],
    ["find_symbol_references", FindSymbolReferencesInputSchema.strict()],
    ["grep", GrepInputSchema.strict()],
  ] as const,
);

// Match equivalent page requests without widening scope across queries, files or versions.
function evidenceKey(call: CoBunToolCall) {
  let args = call.arguments;
  const schema = querySchemas.get(call.name);
  if (schema && args.length <= 16384) {
    // Known schemas emit properties in declaration order. Unknown fields,
    // malformed receipts and other tool types keep their exact arguments.
    try {
      const normalized = schema.safeParse(JSON.parse(args));
      if (normalized.success) args = JSON.stringify(normalized.data);
    } catch { /* Legacy unstructured arguments. */ }
  }
  if (call.name === "read_file" && args.length <= 16384) {
    try {
      const input = ReadFileInputSchema.safeParse(JSON.parse(args)).data;
      if (input)
        args = JSON.stringify([input.path, input.query, input.startLine ?? 1, input.endLine]);
    } catch {
      // Preserve the raw signature of legacy receipts.
    }
  }
  return call.name + "\0" + args;
}

function incomplete(content: string) {
  return content.includes("[truncated for context budget]")
    || content.includes("[truncated by read_file]");
}

/** Keep the first complete observation in the prompt prefix. Never edit the
 * transcript or substitute a result before a fresh tool execution.
 */
export function projectAgentHistory(
  history: CoBunMessage[],
  memory?: string,
  attemptsLeft?: number,
  staged = false,
): CoBunMessage[] {
  const messages = projectInterruptedReplies(
    withProjectMemory(history, memory, memory ? latestTaskRoot(history) : undefined),
  );
  const seen = new Map<string, string>();
  let projected: CoBunMessage[] | undefined;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "assistant") continue;
    const previous = messages[index - 1];
    if (message.role !== "tool" || previous?.role !== "assistant") {
      seen.clear();
      continue;
    }
    const calls = previous.content.flatMap(block =>
      block.type === "tool_call" ? [block.toolCall] : []
    );
    if (
      !calls.length || calls.length !== message.content.length || calls.some((call, i) => {
        const block = message.content[i];
        return !localReads.has(call.name) || block.type !== "tool_result"
          || block.toolResult.name !== call.name
          || block.toolResult.toolCallId !== call.id || block.toolResult.isError
          || block.toolResult.recovery;
      })
    ) {
      seen.clear();
      continue;
    }
    let content: CoBunMessage["content"] | undefined;
    let reused = 0;
    for (const [i, block] of message.content.entries()) {
      if (block.type !== "tool_result") continue;
      const result = block.toolResult;
      const key = evidenceKey(calls[i]);
      const prior = seen.get(key);
      const body = result.content;
      if (incomplete(body)) {
        seen.delete(key);
        continue;
      }
      if (!prior || (body !== prior && !body.startsWith(prior + "\n\n[Loop guard] "))) {
        seen.set(key, body);
        continue;
      }
      reused++;
      if (prior.length < 1024 && result.name !== "read_file") continue;
      content ??= message.content.slice();
      content[i] = {
        ...block,
        toolResult: {
          ...result,
          content: (prior.length < 1024
            ? prior
              + "\n\n[Fresh read unchanged. Use these contents now. Re-read only on conflict or evidence of a change.]"
            : "[Fresh read returned the same output as the earlier call with these arguments. Use that result.]")
            + body.slice(prior.length),
        },
      };
    }
    // Only the current request sees this reminder. Never mutate the saved receipt or prompt prefix.
    const last = message.content.length - 1;
    const tail = (content ?? message.content)[last];
    if (
      index === messages.length - 1 && reused === calls.length && tail.type === "tool_result"
      && (calls.length > 1 || tail.toolResult.name !== "read_file")
    ) {
      content ??= message.content.slice();
      content[last] = {
        ...tail,
        toolResult: {
          ...tail.toolResult,
          content: tail.toolResult.content
            + "\n\n[No new evidence from this batch. Reuse the recorded results. Take the next step or target a specific missing fact.]",
        },
      };
    }
    if (content) {
      projected ??= messages.slice();
      projected[index] = { ...message, content };
    }
  }
  return projectTurnBudget(projected ?? messages, attemptsLeft, staged);
}

// Keep the reminder ephemeral and outside read de-duplication. Edits break the
// read cache, but a successful edit or a conflict still consumes a model turn.
function projectTurnBudget(
  messages: CoBunMessage[],
  attemptsLeft: number | undefined,
  staged: boolean,
): CoBunMessage[] {
  if (attemptsLeft === undefined || attemptsLeft < 0 || attemptsLeft > 7) return messages;
  const message = messages.at(-1);
  const previous = messages.at(-2);
  if (message?.role !== "tool" || previous?.role !== "assistant") return messages;
  const tail = message.content.at(-1);
  if (tail?.type !== "tool_result") return messages;
  const result = tail.toolResult;
  if (
    result.recovery || incomplete(result.content)
    || !(staged && result.name === "update_plan")
      && !["read_file", "write_file", "edit_file", "apply_patch"].includes(result.name)
    || !previous.content.some(block =>
      block.type === "tool_call" && block.toolCall.id === result.toolCallId
      && block.toolCall.name === result.name
    )
  ) return messages;
  // Never infer that a whole batch succeeded from its last receipt.
  const complete = message.content.every(block =>
    block.type === "tool_result" && !block.toolResult.isError && !block.toolResult.recovery
    && !incomplete(block.toolResult.content)
  );
  const nextStep = !complete
    ? "Check partial or failed results first. On conflict, reread only the changed input before merging."
    : result.name === "read_file" && message.content.length > 1
    ? "Use the reads now. For each requested write_file choose intent=create for a new file, overwrite only for an observed existing file. Omit expectedHash unless explicitly supplied. Never copy one intent across a mixed batch."
    : result.name === "read_file"
    ? "Reuse these reads. A read does not apply a requested change. If ready, make the authorized edit now. Skip reads for new outputs."
    : "Do not repeat successful writes. Finish outstanding work. Use only available checks. If the host verifies automatically, return the requested handoff.";
  // A stage can end at a tool boundary. A status-only reply here would skip its required edit.
  const stageAction = staged && complete
    && message.content.every(block =>
      block.type === "tool_result"
      && (block.toolResult.name === "read_file" || block.toolResult.name === "update_plan")
    );
  const guidance = attemptsLeft === 0
    ? stageAction
      ? "If the current stage requires a file, perform one complete authorized stage action now, before the automatic pause. A plan or read alone does not deliver a file. Respect corrections and stop points. If blocked, report the blocker."
      : "Last reply before pause. Report actual progress and anything still unverified."
    : (attemptsLeft + 1) + " model replies left including this one. "
      + nextStep + " "
      + (staged
        ? "Follow the latest instruction and stop at the stage boundary."
        : "Batch independent actions when safe. Respect stop points and reserve one reply to report the outcome.");
  const content = message.content.slice();
  content[content.length - 1] = {
    ...tail,
    toolResult: { ...result, content: result.content + "\n\n[Run budget: " + guidance + "]" },
  };
  const updated = messages.slice();
  updated[updated.length - 1] = { ...message, content };
  return updated;
}
