import { resolve } from "node:path";
import { z } from "zod";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import type { Checkpoint, CheckpointManager } from "@cobun-oven/sandbox";
import type { SessionManager } from "@cobun-oven/session";
import { runCleanupSteps } from "@cobun-oven/shared";
import {
  isReadOnlyTool,
  type FileVersions,
  type CoBunTool,
  type ToolResult,
} from "@cobun-oven/tools";
import { isFileMutationTool } from "./AgentAudit.js";
import { workspaceEditPath, workspaceEditPaths } from "./AgentRunEvidence.js";
import { safeAgentLoopErrorMessage } from "./AgentRunOutcome.js";
import type { AgentToolTurn } from "./AgentToolTurn.js";
import {
  captureWorkspaceMutationSnapshot,
  compareWorkspaceMutationSnapshots,
  type WorkspaceMutationDelta,
} from "./WorkspaceMutationTracker.js";

interface ToolEffectContext {
  cwd: string;
  call: CoBunToolCall;
  tool: CoBunTool;
  turn: Pick<AgentToolTurn, "recordLateReturn">;
  session: Pick<SessionManager, "logEvent">;
  checkpoints: Pick<CheckpointManager, "recordWriteReceipt" | "recordAfterContent">;
  checkpoint?: Checkpoint;
  normalized?: Record<string, unknown>;
  rememberOriginal?: (path: string, hash: string) => void;
  recordGitEdit?: (path: string, before?: string, after?: string) => void;
  register: (paths: string[], delta?: WorkspaceMutationDelta) => void;
  warn: (message: string) => void;
}

const originalHash = z.string().regex(/^[0-9a-f]{64}$/);
const fileReceipt = z.object({ beforeHash: originalHash.nullable() });
const patchReceipts = z.array(z.object({ path: z.string(), beforeHash: originalHash }));

/** A timeout or a lost transport cannot establish what a remote writer actually did. */
export function hasUncertainOutcome(result: ToolResult): boolean {
  const code = result.failure?.code;
  return code === "outcome_unknown" || code === "timeout" || code === "cancelled";
}

/** Track one admitted tool through its actual return, including writes after the caller stops waiting. */
export async function trackToolEffects(context: ToolEffectContext) {
  const { cwd, call, tool, checkpoint, checkpoints, session } = context;
  const mutatesFiles = isFileMutationTool(call.name);
  const mayWrite = mutatesFiles || tool.execution?.readOnly === false
    || ["write", "execute", "dangerous"].includes(tool.risk);
  const snapshot = () => captureWorkspaceMutationSnapshot(cwd, { ignoreCoBunState: true });
  const targets = mutatesFiles ? workspaceEditPaths(cwd, call, context.normalized) : [];
  let before = mayWrite ? await snapshot() : undefined;
  let scan = Promise.resolve();

  function assertObserved(versions: Pick<FileVersions, "assertObserved">) {
    if (
      !before
      || (call.name !== "apply_patch"
        && (call.name !== "write_file" || context.normalized?.expectedHash))
    ) return;
    for (const path of targets) {
      if (before.pathFingerprints[path]) versions.assertObserved(resolve(cwd, path), path);
    }
  }

  function recordChanges(result: ToolResult, confirmedPaths: string[] = []): Promise<void> {
    if (!before && !confirmedPaths.length) return Promise.resolve();
    if (result.failure?.details?.executionStarted === false) return Promise.resolve();

    // Cancellation and the final return may overlap. Compare consecutive snapshots in order.
    const compare = async () => {
      const after = before && await snapshot();
      if (result.ok && mutatesFiles && before && after && context.recordGitEdit) {
        for (const path of targets) {
          context.recordGitEdit(path, before.pathFingerprints[path], after.pathFingerprints[path]);
        }
      }
      const delta = compareWorkspaceMutationSnapshots(before, after);
      if (delta) context.register(delta.paths, delta);
      if (after) before = after;
      // Git may be unavailable or ignore an explicitly written path.
      const missing = confirmedPaths.filter(path => !delta?.paths.includes(path));
      if (missing.length) context.register(missing);
    };
    scan = scan.then(compare, compare);
    return scan;
  }

  function recordWriteReceipt(result: ToolResult): void {
    if (!result.ok) return;
    if (mutatesFiles && context.rememberOriginal) {
      if (call.name === "apply_patch") {
        const receipts = patchReceipts.safeParse(result.metadata?.patchOriginals);
        for (const receipt of receipts.data ?? []) {
          const path = workspaceEditPath(cwd, receipt.path);
          if (path) context.rememberOriginal(path, receipt.beforeHash);
        }
      } else {
        const receipt = fileReceipt.safeParse(result.metadata?.fileWrite);
        if (receipt.data?.beforeHash) {
          const [path] = workspaceEditPaths(cwd, call, context.normalized);
          if (path) context.rememberOriginal(path, receipt.data.beforeHash);
        }
      }
    }
    if (!checkpoint) return;
    try {
      if (result.metadata?.fileWrite !== undefined) {
        checkpoints.recordWriteReceipt(checkpoint, result.metadata.fileWrite);
      } else if (call.name === "write_file" && typeof context.normalized?.content === "string") {
        // Bind legacy whole-file writes to their declared output, never to a later disk read.
        checkpoints.recordAfterContent(checkpoint, context.normalized.content);
      }
    } catch (error) {
      context.warn(`Could not verify the rollback state: ${safeAgentLoopErrorMessage(error)}`);
    }
  }

  async function onLateResult(result: ToolResult): Promise<void> {
    const known = !hasUncertainOutcome(result)
      && result.failure?.details?.executionSettled !== false;
    try {
      await runCleanupSteps(
        () => {
          if (known) context.turn.recordLateReturn(call, result.ok);
        },
        () => recordWriteReceipt(result),
        () =>
          recordChanges(
            result,
            result.ok ? targets : [],
          ),
      );
      session.logEvent("tool_settled_after_interruption", {
        toolCallId: call.id,
        toolName: call.name,
        outcome: known ? (result.ok ? "success" : "failure") : "unknown",
      });
    } catch (error) {
      session.logEvent("tool_reconciliation_failed", {
        toolCallId: call.id,
        toolName: call.name,
        message: safeAgentLoopErrorMessage(error),
      });
    }
  }

  return {
    assertObserved,
    recordChanges,
    recordWriteReceipt,
    onLateResult: isReadOnlyTool(tool) ? undefined : onLateResult,
  };
}
