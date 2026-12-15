import { createHash } from "node:crypto";
import type { CoBunMessage, CoBunToolCall } from "@cobun-oven/model-providers";
import { ReadFileInputSchema } from "@cobun-oven/tools";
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

/** Only an uninterrupted series of completed local reads can pause a run.
 * A single parallel batch counts once. Keep only fingerprints, never file contents.
 */
export class ReadCycleGuard {
  private readonly recent: string[] = [];
  private batch?: { remaining: number; fingerprints: string[] };
  private stalled = false;
  public get pauseReason() {
    return this.stalled
      ? "Paused after " + PAUSE_AFTER
        + " unchanged local read cycles. Resume to continue from the saved tool results."
      : undefined;
  }
  public reset() {
    this.recent.length = 0;
    this.stalled = false;
    this.batch = undefined;
  }
  public begin(calls: readonly CoBunToolCall[]) {
    if (this.batch) this.reset();
    this.stalled = false;
    if (!calls.length || !calls.every(call => localReads.has(call.name))) return this.reset();
    this.batch = { remaining: calls.length, fingerprints: [] };
  }
  public observe(signature: string, content?: string) {
    const batch = this.batch;
    if (!batch) return;
    if (content === undefined || incomplete(content))
      return this.reset();
    batch.fingerprints.push(
      createHash("sha256").update(signature).update("\0").update(content).digest("hex"),
    );
    if (--batch.remaining) return;
    this.batch = undefined;
    this.recent.push(createHash("sha256").update(batch.fingerprints.sort().join("")).digest("hex"));
    if (this.recent.length > MAX_PERIOD * PAUSE_AFTER) this.recent.shift();
    const end = this.recent.length;
    for (let period = 1; period <= MAX_PERIOD && period * 3 <= end; period++) {
      let matched = period;
      while (
        matched < end && this.recent[end - matched - 1] === this.recent[end - matched - 1 + period]
      ) matched++;
      if (matched < period * 3) continue;
      const count = Math.floor(matched / period);
      this.stalled = count >= PAUSE_AFTER;
      if (matched % period === 0 && (count === 3 || count === 5 || count === 7))
        return { period, count, limit: PAUSE_AFTER };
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

// Match equivalent page requests without widening scope across queries, files or versions.
function evidenceKey(call: CoBunToolCall) {
  let args = call.arguments;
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
    let tail = (content ?? message.content)[last];
    if (
      index === messages.length - 1 && reused === calls.length && tail.type === "tool_result"
      && (calls.length > 1 || tail.toolResult.name !== "read_file")
    ) {
      content ??= message.content.slice();
      tail = content[last] = {
        ...tail,
        toolResult: {
          ...tail.toolResult,
          content: tail.toolResult.content
            + "\n\n[No new evidence from this batch. Reuse the recorded results. Take the next step or target a specific missing fact.]",
        },
      };
    }
    if (
      index === messages.length - 1 && attemptsLeft !== undefined && attemptsLeft >= 0
      && attemptsLeft <= 7
      && tail.type === "tool_result" && tail.toolResult.name === "read_file"
      && !incomplete(tail.toolResult.content)
    ) {
      const guidance = attemptsLeft === 0
        ? "Last reply before pause. Report actual progress and anything still unverified."
        : (attemptsLeft + 1)
          + " model replies left including this one. If ready, proceed directly to the requested action. Read only missing or changed evidence. Respect stop points and reserve one reply to report the outcome.";
      content ??= message.content.slice();
      content[last] = {
        ...tail,
        toolResult: {
          ...tail.toolResult,
          content: tail.toolResult.content + "\n\n[Run budget: " + guidance + "]",
        },
      };
    }
    if (content) {
      projected ??= messages.slice();
      projected[index] = { ...message, content };
    }
  }
  return projected ?? messages;
}
