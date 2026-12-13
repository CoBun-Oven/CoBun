import { createHash } from "node:crypto";
import { z } from "zod";
import type { CoBunMessage, CoBunToolCall } from "@cobun-oven/model-providers";
import { canonicalJsonStringify } from "@cobun-oven/shared";
import { isReadOnlyTool, type CoBunTool } from "@cobun-oven/tools";

import { startsTaskInstruction } from "./MessageBuilder.js";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const receiptSchema = z.object({
  name: z.string().min(1),
  raw: fingerprint,
  admitted: fingerprint.optional(),
  effect: fingerprint.optional(),
  // An extension's schema may be unavailable during offline compaction.
  arguments: z.string().optional(),
  backgroundTaskId: z.string().optional(),
});
type Receipt = z.infer<typeof receiptSchema>;
type ResolveTool = (name: string) => CoBunTool | undefined;
const digest = (value: unknown) =>
  createHash("sha256").update(canonicalJsonStringify(value)).digest("hex");

function receipt(
  call: CoBunToolCall,
  resolveTool?: ResolveTool,
  backgroundTaskId?: string,
  workspaceRoot?: string,
): Receipt | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(call.arguments);
  } catch {
    return;
  }
  const tool = resolveTool?.(call.name);
  const admitted = tool?.inputSchema.safeParse(raw);
  return {
    name: call.name,
    raw: digest(raw),
    ...(admitted?.success && (!tool?.recoveryIdentity || workspaceRoot)
      ? { admitted: digest(admitted.data) }
      : { arguments: call.arguments }),
    ...(admitted?.success && tool?.recoveryIdentity && workspaceRoot
      ? { effect: digest(tool.recoveryIdentity(admitted.data, workspaceRoot)) }
      : {}),
    ...(backgroundTaskId ? { backgroundTaskId } : {}),
  };
}

function* liveReceipts(
  history: readonly CoBunMessage[],
  instructionIndex: number,
  resolveTool?: ResolveTool,
  workspaceRoot?: string,
) {
  const pending = new Map<string, CoBunToolCall>();
  for (let i = instructionIndex + 1; i < history.length; i++) {
    const message = history[i];
    if (startsTaskInstruction(message)) break;
    if (message.role !== "tool") pending.clear();
    for (const block of message.content) {
      if (message.role === "assistant" && block.type === "tool_call")
        pending.set(block.toolCall.id, block.toolCall);
      if (message.role !== "tool" || block.type !== "tool_result") continue;
      const result = block.toolResult;
      const call = pending.get(result.toolCallId);
      if (!call || call.name !== result.name) continue;
      pending.delete(result.toolCallId);
      let backgroundTaskId: string | undefined;
      if (result.recovery === "not_started") continue;
      if (!result.recovery && message.metadata?.kind !== "crash_recovery") {
        if (call.name !== "bash" || result.isError) continue;
        try {
          const data = JSON.parse(result.content);
          if (data?.status !== "running" || typeof data.taskId !== "string" || !data.taskId)
            continue;
          backgroundTaskId = data.taskId;
        } catch {
          continue;
        }
      }
      const entry = receipt(call, resolveTool, backgroundTaskId, workspaceRoot);
      if (entry) yield entry;
    }
  }
}

// Earlier versions could attach the archive to a steering message instead of the task root.
function* archivedReceipts(history: readonly CoBunMessage[], start: number) {
  for (let i = start; i < history.length; i++) {
    const message = history[i];
    if (i > start && startsTaskInstruction(message)) break;
    if (i !== start && message.metadata?.kind !== "mid_turn_interjection") continue;
    const archive = message.metadata?.toolRecovery;
    if (archive === undefined) continue;
    const result = receiptSchema.array().safeParse(archive);
    if (!result.success)
      throw Error(
        "The saved tool recovery record is invalid. Restore the session or start a new instruction.",
      );
    yield* result.data;
  }
}

// A tool upgrade can supply a different fingerprint for the same original arguments.
function evidenceKey(item: Receipt): string {
  return JSON.stringify([
    item.name,
    item.backgroundTaskId,
    item.raw,
    item.admitted,
    item.effect,
    item.arguments !== undefined,
  ]);
}

/** Keep recovery evidence on its originating instruction when compaction removes a tool exchange. */
export function preserveToolRecovery(
  source: readonly CoBunMessage[],
  compacted: CoBunMessage[],
  instructionIndex: number,
  resolveTool?: ResolveTool,
  workspaceRoot?: string,
): void {
  const instruction = source[instructionIndex];
  if (!instruction) return;
  const retainedIndex = compacted.findIndex(m => m.id === instruction.id);
  if (retainedIndex < 0) throw Error("Compaction removed the active instruction.");
  const key = (item: Receipt) => JSON.stringify([item.name, item.raw, item.backgroundTaskId]);
  const retained = new Set(Array.from(liveReceipts(compacted, retainedIndex), key));
  const archive = new Map<string, Receipt>();
  const withEffect = new Set<string>();
  function archiveReceipt(item: Receipt) {
    if (item.effect && item.arguments === undefined) withEffect.add(key(item));
    archive.set(evidenceKey(item), item);
  }
  for (const item of archivedReceipts(source, instructionIndex)) archiveReceipt(item);
  for (const item of liveReceipts(source, instructionIndex, resolveTool, workspaceRoot)) {
    if (!retained.has(key(item))) archiveReceipt(item);
  }
  if (archive.size) {
    const target = compacted[retainedIndex];
    const toolRecovery = Array.from(archive.values()).filter(item =>
      item.arguments === undefined || !withEffect.has(key(item))
    );
    target.metadata = { ...target.metadata, toolRecovery };
    for (let i = retainedIndex + 1; i < compacted.length; i++) {
      const message = compacted[i];
      if (startsTaskInstruction(message)) break;
      if (message.metadata?.kind !== "mid_turn_interjection" || !message.metadata.toolRecovery)
        continue;
      const metadata = { ...message.metadata };
      delete metadata.toolRecovery;
      compacted[i] = { ...message, metadata };
    }
  }
}

/** Match unfinished effects even when a new provider ID or equivalent validated arguments are used. */
export function createInterruptedToolReplayGuard(
  history: readonly CoBunMessage[],
  instructionId?: string,
  finishedBackgroundTasks?: ReadonlySet<string>,
  workspaceRoot?: string,
) {
  const unresolved = new Map<string, Receipt[]>();
  const seen = new Set<string>();
  const normalized = new WeakMap<CoBunTool, { count: number; keys: Set<string> }>();
  function add(item: Receipt) {
    if (item.backgroundTaskId && finishedBackgroundTasks?.has(item.backgroundTaskId)) return;
    const key = evidenceKey(item);
    if (seen.has(key)) return;
    seen.add(key);
    const entries = unresolved.get(item.name) ?? [];
    entries.push(item);
    unresolved.set(item.name, entries);
  }
  const start = history.findIndex(m => m.role === "user" && m.id === instructionId);
  if (start >= 0) {
    for (const item of archivedReceipts(history, start)) add(item);
    for (const item of liveReceipts(history, start)) add(item);
  }
  function remember(call: CoBunToolCall) {
    const item = receipt(call);
    if (item) add(item);
  }
  function check(
    tool: CoBunTool,
    raw: unknown,
    admitted: unknown,
    canRunHook?: () => boolean,
  ): string | undefined {
    const prior = unresolved.get(tool.name);
    if (!prior || (isReadOnlyTool(tool) && !canRunHook?.())) return;
    let cache = normalized.get(tool);
    if (!cache) {
      cache = { count: 0, keys: new Set<string>() };
      normalized.set(tool, cache);
    }
    const { keys } = cache;
    while (cache.count < prior.length) {
      const previous = prior[cache.count];
      keys.add("raw:" + previous.raw);
      if (previous.effect) keys.add("effect:" + previous.effect);
      if (previous.admitted) keys.add(previous.admitted);
      if (previous.arguments !== undefined) {
        let previousInput: unknown;
        try {
          previousInput = JSON.parse(previous.arguments);
          if (digest(previousInput) !== previous.raw) throw Error();
        } catch {
          throw Error("The saved tool arguments do not match their recovery record.");
        }
        const parsed = tool.inputSchema.safeParse(previousInput);
        if (parsed.success) {
          keys.add(digest(parsed.data));
          if (tool.recoveryIdentity && workspaceRoot)
            keys.add("effect:" + digest(tool.recoveryIdentity(parsed.data, workspaceRoot)));
        }
      }
      cache.count++;
    }
    const matches = cache.keys.has("raw:" + digest(raw)) || cache.keys.has(digest(admitted))
      || Boolean(
        tool.recoveryIdentity && workspaceRoot
          && cache.keys.has("effect:" + digest(tool.recoveryIdentity(admitted, workspaceRoot))),
      );
    if (matches)
      return "This instruction already attempted the same tool and arguments. Its final result is unresolved. Inspect the affected state with a read-only tool. If the action still needs to be repeated, request a new user instruction.";
    return undefined;
  }
  return { remember, check };
}
