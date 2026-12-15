import type { Checkpoint } from "@cobun-oven/sandbox";
import type { ToolResult } from "@cobun-oven/tools";
import type { AgentTurnContext, VerificationPorts } from "./AgentRunPorts.js";
import type { AdmissionContext } from "./AgentToolAdmission.js";
import type { CheckpointManager, RollbackManager } from "@cobun-oven/sandbox";
import type { WorkspaceMutationDelta } from "../WorkspaceMutationTracker.js";
import { workspaceEditPaths } from "../AgentRunEvidence.js";
import { safeAgentLoopErrorMessage } from "../AgentRunOutcome.js";
import { isFullAccessEnabled } from "@cobun-oven/config";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import { eventBus } from "../../events/EventBus.js";
import picocolors from "picocolors";
import path from "path";
import { readBoundedRegularFile, resolveSafePath } from "@cobun-oven/shared";
import { buildAuditDiff, isFileMutationTool, sha256, toolTargetPath } from "../AgentAudit.js";
import { verifyEditedFile } from "../../verification/PostEditVerifier.js";
import { reviewEditTransaction, EDIT_FILE_MAX_BYTES } from "../EditReviewTransaction.js";

export interface EditContext
  extends
    Pick<AgentTurnContext, "cwd" | "config" | "sessionManager" | "interaction">,
    Pick<VerificationPorts, "executeProjectCommand">,
    Pick<AdmissionContext, "options">
{
  signal: AbortSignal;
  runSignal?: AbortSignal;
  checkpointManager: CheckpointManager;
  rollbackManager: RollbackManager;
  registerWorkspaceMutation(paths: string[], source: string, delta?: WorkspaceMutationDelta): void;
}

interface EditTarget {
  targetPath?: string;
  workspaceTargetPath?: string;
  absoluteTargetPath?: string;
  editCheckpoint?: Checkpoint;
  beforeContent: string | null;
}

/** Resolve the admitted target once and preserve its pre-edit contents for review. */
export async function prepareEdit(
  host: EditContext,
  tc: CoBunToolCall,
  parsedArgs: Record<string, unknown>,
): Promise<EditTarget> {
  let beforeContent: string | null = null;
  let editCheckpoint: Checkpoint | undefined;

  const fullAccess = isFullAccessEnabled(host.config);
  const targetPath = toolTargetPath(parsedArgs);
  let absoluteTargetPath: string | undefined;
  let workspaceTargetPath: string | undefined;
  if (targetPath) {
    try {
      workspaceTargetPath = resolveSafePath(host.cwd, targetPath);
      absoluteTargetPath = workspaceTargetPath;
    } catch {
      absoluteTargetPath = fullAccess
        ? path.resolve(host.cwd, targetPath)
        : undefined;
    }
  }
  if (
    isFileMutationTool(tc.name)
    && targetPath
    && workspaceTargetPath
  ) {
    try {
      const checkpoint = await host.checkpointManager.captureBeforeState(
        tc.id,
        targetPath,
        true,
      );
      editCheckpoint = checkpoint;
      beforeContent = checkpoint.backups[0].originalContent;

      eventBus.emitEvent("checkpoint_created", {
        checkpointId: checkpoint.id,
        timestamp: checkpoint.timestamp,
        message: `Before executing ${tc.name} on ${targetPath}`,
      });
    } catch (error: unknown) {
      if (!fullAccess) throw error;
      host.interaction.showText(
        picocolors.yellow(
          `⚠ Full Access: checkpoint unavailable for ${targetPath}; proceeding without CoBun rollback coverage. ${
            safeAgentLoopErrorMessage(error)
          }`,
        ),
      );
    }
  }

  return { targetPath, workspaceTargetPath, absoluteTargetPath, editCheckpoint, beforeContent };
}

/** Audit and verify the final accepted contents under the same writer lease. */
export async function checkEdits(
  host: EditContext,
  tc: CoBunToolCall,
  edit: EditTarget,
  normalized: Record<string, unknown>,
  finalResult: ToolResult,
): Promise<ToolResult> {
  const { targetPath, workspaceTargetPath, absoluteTargetPath, editCheckpoint, beforeContent } =
    edit;
  const fullAccess = isFullAccessEnabled(host.config);
  if (
    finalResult.ok
    && targetPath
    && absoluteTargetPath
    && isFileMutationTool(tc.name)
  ) {
    const review = await reviewEditTransaction({
      signal: host.runSignal,
      language: host.config.language,
      cwd: host.cwd,
      filePath: targetPath,
      absolutePath: absoluteTargetPath,
      before: beforeContent,
      checkpoint: editCheckpoint,
      checkpoints: host.checkpointManager,
      rollback: host.rollbackManager,
      interaction: host.interaction,
      autoAccept: fullAccess || host.options?.nonInteractive === true,
      agent: host.options.agent,
    });
    if (!review.ok) finalResult = review;
  }

  if (
    finalResult.ok
    && targetPath
    && absoluteTargetPath
    && workspaceTargetPath
    && isFileMutationTool(tc.name)
  ) {
    const auditedTargetPath = path
      .relative(host.cwd, workspaceTargetPath)
      .split(path.sep).join("/");
    host.registerWorkspaceMutation([auditedTargetPath], tc.name);
    try {
      const afterContent = readBoundedRegularFile(
        absoluteTargetPath,
        EDIT_FILE_MAX_BYTES,
      );
      if (afterContent === undefined) {
        throw new Error("Edited file disappeared before audit.");
      }
      host.sessionManager.recordFileModification(
        auditedTargetPath,
        buildAuditDiff(targetPath, beforeContent, afterContent),
        beforeContent === null ? undefined : sha256(beforeContent),
        sha256(afterContent),
      );
    } catch (error: unknown) {
      host.sessionManager.logEvent("file_audit_failed", {
        path: targetPath,
        message: safeAgentLoopErrorMessage(error),
      });
    }
  }

  if (finalResult.ok && tc.name === "apply_patch") {
    const paths = workspaceEditPaths(host.cwd, tc, normalized);
    if (paths.length) host.registerWorkspaceMutation(paths, tc.name);
  }
  // Verify the final accepted content, including partial hunk selections.
  if (
    finalResult.ok
    && absoluteTargetPath
    && isFileMutationTool(tc.name)
  ) {
    const verification = await verifyEditedFile({
      cwd: host.cwd,
      file: absoluteTargetPath,
      trusted: fullAccess || host.config.security.trustProjectExecutables,
      signal: host.signal,
      execute: (request) => host.executeProjectCommand(request),
    });
    if (!verification.ok) finalResult = verification;
  }

  return finalResult;
}
