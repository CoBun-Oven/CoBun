import { relative, sep } from "node:path";
import type { CoBunMessage, CoBunToolCall } from "@cobun-oven/model-providers";
import { redactAuditText, type RunJournal, type TaskPlan } from "@cobun-oven/session";
import { resolveSafePath } from "@cobun-oven/shared";
import { startsTaskInstruction } from "./MessageBuilder.js";
import { editTargetPaths, isFileMutationTool } from "./AgentAudit.js";
import type { VerificationSnapshot } from "../verification/VerificationWorkspace.js";
import type { AgentRunReceipt } from "./AgentRunOutcome.js";

export interface AgentRunEvidenceInput {
  modifiedFiles: readonly string[];
  autoCommit?: AgentRunReceipt["autoCommit"];
  taskPlan?: TaskPlan;
  verifiedSnapshot?: VerificationSnapshot;
  verification: AgentRunReceipt["verification"];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costKnown: boolean;
  costUsd: number;
}

/** Ignore stale journal records and leave active status to the live turn. */
export function taskOutcome(journal: RunJournal | undefined, instructionId: string | undefined) {
  if (!journal?.instructionId || journal.instructionId !== instructionId) return;
  if (journal.state === "aborted") return journal.phase === "paused" ? "paused" : "stopped";
  if (
    journal.state === "interrupted" || journal.state === "failed" || journal.state === "completed"
  ) return journal.state;
}

/** Compare plan promises only against files observed in the verified instruction. */
export function deliveryEvidence(
  plan?: TaskPlan,
  snapshot?: VerificationSnapshot,
): AgentRunReceipt["delivery"] {
  const binding = plan?.binding;
  if (binding?.purpose !== "execution" || !binding.deliverables?.length) return;
  const verified = new Set(snapshot && "digest" in snapshot ? snapshot.nonEmptyEdits : []);
  const confirmed: string[] = [];
  const outstanding: string[] = [];
  for (const file of binding.deliverables)
    (verified.has(file) ? confirmed : outstanding).push(redactAuditText(file));
  return { confirmed, outstanding };
}

/** Build a stable run receipt from persisted evidence without mutating session state. */
export function createAgentRunReceipt(
  input: AgentRunEvidenceInput,
): AgentRunReceipt {
  const taskPlan = input.taskPlan;
  const plan = taskPlan
    ? {
      total: taskPlan.items.length,
      completed: taskPlan.items.filter((item) => item.status === "completed")
        .length,
      inProgress: taskPlan.items.filter(
        (item) => item.status === "in_progress",
      ).length,
      pending: taskPlan.items.filter((item) => item.status === "pending")
        .length,
    }
    : undefined;
  const verification = input.verification;
  const delivery = deliveryEvidence(
    taskPlan,
    verification === "passed" ? input.verifiedSnapshot : undefined,
  );
  return {
    modifiedFiles: [...new Set(input.modifiedFiles.map(redactAuditText))],
    verification,
    ...(verification === "passed" && input.verifiedSnapshot && "digest" in input.verifiedSnapshot
      ? { workspaceDigest: input.verifiedSnapshot.digest }
      : {}),
    ...(input.autoCommit ? { autoCommit: input.autoCommit } : {}),
    usage: {
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      cacheReadTokens: input.cacheReadTokens,
    },
    cost: {
      known: input.costKnown,
      usd: input.costKnown ? Number(input.costUsd.toFixed(6)) : null,
    },
    ...(plan ? { plan } : {}),
    ...(delivery ? { delivery } : {}),
  };
}

/** Use the same portable workspace key for mutation paths and their original hashes. */
export function workspaceEditPath(cwd: string, candidate: string) {
  if (!candidate) return;
  try {
    return relative(cwd, resolveSafePath(cwd, candidate)).split(sep).join("/");
  } catch {
    // Full Access may legitimately edit outside the workspace.
    return;
  }
}

/** Resolve only the targets of a recognized edit inside this workspace, including both sides of moves. */
export function workspaceEditPaths(
  cwd: string,
  call: CoBunToolCall,
  normalized?: Record<string, unknown>,
): string[] {
  if (!isFileMutationTool(call.name)) return [];
  let args: Record<string, unknown>;
  try {
    args = normalized ?? toUnknownRecord(JSON.parse(call.arguments));
  } catch {
    return [];
  }
  const candidates = editTargetPaths(call.name, args);
  const paths = new Set<string>();
  for (const candidate of candidates) {
    const local = workspaceEditPath(cwd, candidate);
    if (local) paths.add(local);
  }
  return [...paths];
}

/** Recover old or interrupted exchanges within the originating instruction. Provider IDs are batch-local. */
export function recoverInstructionEdits(
  history: readonly CoBunMessage[],
  index: number,
  cwd: string,
  mayModifyWorkspace: (toolName: string) => boolean,
) {
  const paths = new Set<string>();
  let uncertain = false;
  const pending = new Map<string, CoBunToolCall>();
  if (index < 0) return { paths: [], uncertain };
  for (let i = index; i < history.length; i++) {
    const message = history[i];
    if (i > index && startsTaskInstruction(message)) break;
    if (message.role === "user") {
      const archive = message.metadata?.toolRecovery;
      if (Array.isArray(archive)) {
        for (const entry of archive) {
          const name = toUnknownRecord(entry).name;
          if (typeof name === "string" && name && mayModifyWorkspace(name)) uncertain = true;
        }
      }
    }
    if (message.role !== "tool") pending.clear();
    for (const block of message.content) {
      if (message.role === "assistant" && block.type === "tool_call")
        pending.set(block.toolCall.id, block.toolCall);
      if (message.role !== "tool" || block.type !== "tool_result") continue;
      const result = block.toolResult;
      const call = pending.get(result.toolCallId);
      if (!call || call.name !== result.name) continue;
      pending.delete(call.id);
      if (result.recovery === "not_started" || (!result.recovery && result.isError)) continue;
      const targets = workspaceEditPaths(cwd, call);
      if (result.recovery) {
        uncertain ||= targets.length > 0
          || (!isFileMutationTool(call.name) && mayModifyWorkspace(call.name));
      } else for (const path of targets) paths.add(path);
    }
  }
  return { paths: [...paths], uncertain };
}

function toUnknownRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
