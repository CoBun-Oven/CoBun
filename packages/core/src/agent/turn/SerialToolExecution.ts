import type { WorkspaceMutationDelta } from "../WorkspaceMutationTracker.js";
import { hasUncertainOutcome, trackToolEffects } from "../AgentToolEffects.js";
import type { AgentToolTurn } from "../AgentToolTurn.js";
import { workspaceEditPaths } from "../AgentRunEvidence.js";
import { safeAgentLoopErrorMessage } from "../AgentRunOutcome.js";
import { isFullAccessEnabled } from "@cobun-oven/config";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import type { CheckpointManager, RollbackManager, Checkpoint } from "@cobun-oven/sandbox";
import { isReadOnlyTool, type ToolResult } from "@cobun-oven/tools";
import type { StepRunner } from "../StepRunner.js";
import { eventBus } from "../../events/EventBus.js";
import picocolors from "picocolors";
import path from "path";
import { readBoundedRegularFile, resolveSafePath } from "@cobun-oven/shared";
import {
  buildAuditDiff,
  editTargetPaths,
  isFileMutationTool,
  sha256,
  toolTargetPath,
} from "../AgentAudit.js";
import { verifyEditedFile } from "../../verification/PostEditVerifier.js";
import { recordAgentToolResult } from "../AgentToolResult.js";
import { reviewEditTransaction, EDIT_FILE_MAX_BYTES } from "../EditReviewTransaction.js";
import type {
  AgentChat,
  AgentToolRunner,
  AgentTurnContext,
  VerificationPorts,
} from "./AgentRunPorts.js";
import type { AdmissionContext, ApprovedTool } from "./AgentToolAdmission.js";
import { prepareCommitTool } from "./AgentCommit.js";

export interface SerialExecutionContext
  extends AgentTurnContext, VerificationPorts, Pick<AdmissionContext, "options" | "replayGuard">
{
  signal: AbortSignal;
  runSignal?: AbortSignal;
  stepRunner: Pick<StepRunner, "hasPendingExecutions" | "assertIdle" | "fileVersions">;
  checkpointManager: CheckpointManager;
  rollbackManager: RollbackManager;
  buildChildProcessEnvironment(): NodeJS.ProcessEnv;
  askSelect(
    message: string,
    options: Array<{ value: string; label: string }>,
  ): Promise<string | null>;
  chatModel: AgentChat;
  runTool: AgentToolRunner;
  formatSessionCost(): string;
  addRelevantFile(path: string, reason: string): void;
  registerWorkspaceMutation(paths: string[], source: string, delta?: WorkspaceMutationDelta): void;
}

interface SerialCall {
  tc: CoBunToolCall;
  admission: ApprovedTool;
  toolTurn: AgentToolTurn;
  toolStartedAt: string;
  resultContext: Parameters<typeof recordAgentToolResult>[0];
  admitExecution(): void;
  testCommand?: string;
}

interface EditTarget {
  targetPath?: string;
  workspaceTargetPath?: string;
  absoluteTargetPath?: string;
  editCheckpoint?: Checkpoint;
  beforeContent: string | null;
}

async function prepareEdit(
  host: SerialExecutionContext,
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

async function checkEdits(
  host: SerialExecutionContext,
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

type SerialResult = { kind: "skipped" | "interrupted" } | {
  kind: "returned";
  result: ToolResult;
  terminalSuccess?: string;
};

/** Execute one authorized call under a checkpoint, then review and verify its final effects. */
export async function executeSerialTool(
  host: SerialExecutionContext,
  call: SerialCall,
): Promise<SerialResult> {
  const {
    tc,
    admission,
    toolTurn,
    toolStartedAt,
    resultContext,
    admitExecution,
    testCommand,
  } = call;
  const { decision, evalArgsRecord, rawArgs: parsedArgs } = admission;
  const approvalSignal = host.runSignal;
  let { invocation } = admission;
  const registeredTool = invocation.tool;
  if (tc.name === "git_commit") {
    const prepared = await prepareCommitTool(
      host,
      tc,
      parsedArgs,
      testCommand,
      admitExecution,
      toolTurn,
      invocation,
    );
    if (!prepared) return { kind: "skipped" };
    invocation = prepared;
  }
  const edit = await prepareEdit(host, tc, evalArgsRecord);
  const { targetPath, workspaceTargetPath, editCheckpoint } = edit;
  const preToolContext = {
    sessionId: host.state.sessionId,
    attempt: host.state.attemptCount,
    toolName: tc.name,
    filePath: targetPath,
    agentRole: host.options.agent?.role,
  };
  approvalSignal?.throwIfAborted();
  const preToolHooks = await host.runLifecycleHooks(
    "preToolUse",
    preToolContext,
    admitExecution,
  );
  approvalSignal?.throwIfAborted();

  const skipToolExecution = !preToolHooks.ok;
  host.interaction.progress?.start(
    `Executing tool: ${tc.name}... | Cost: ${host.formatSessionCost()}`,
  );
  const effects = skipToolExecution ? undefined : await trackToolEffects({
    cwd: host.cwd,
    call: tc,
    tool: registeredTool,
    turn: toolTurn,
    session: host.sessionManager,
    checkpoints: host.checkpointManager,
    checkpoint: editCheckpoint,
    normalized: evalArgsRecord,
    recordGitEdit: host.verification.recordGitEdit.bind(host.verification),
    rememberOriginal: (path, hash) => host.verification.rememberOriginal(path, hash),
    register: (paths, delta) => host.registerWorkspaceMutation(paths, tc.name, delta),
    warn: message => host.interaction.showText(`⚠ ${message}`),
  });
  let verificationInputs = tc.name === "run_tests" && !skipToolExecution
    ? await host.captureVerificationInputs()
    : undefined;
  if (!skipToolExecution) admitExecution();
  const result = skipToolExecution
    ? { ok: false, error: preToolHooks.output || `A blocking pre-tool hook rejected ${tc.name}.` }
    : await host.runTool(
      tc,
      host.signal,
      invocation,
      () => {
        effects?.assertObserved(host.stepRunner.fileVersions);
        if (editCheckpoint) host.checkpointManager.assertBeforeEdit(editCheckpoint);
        admission.assertAuthorized();
      },
      effects?.onLateResult,
    );
  const unstarted = result.failure?.details?.executionStarted === false;
  const interruptedEffect = hasUncertainOutcome(result) && !unstarted
    && !isReadOnlyTool(registeredTool);
  const recovery = unstarted
    ? "not_started"
    : interruptedEffect
    ? "execution_unknown"
    : undefined;
  if (interruptedEffect) host.replayGuard.remember(tc);
  const pending = host.stepRunner.hasPendingExecutions()
    || (result.failure?.details?.executionSettled === false
      && (result.failure.code === "cancelled" || result.failure.code === "timeout"));
  if (
    !skipToolExecution && !pending && !unstarted
    && !(isReadOnlyTool(registeredTool) && registeredTool.execution?.idempotent)
  )
    toolTurn.recordReturned(tc, result.ok);
  host.interaction.progress?.stop();
  effects?.recordWriteReceipt(result);
  if (pending || host.signal.aborted) {
    try {
      recordAgentToolResult(
        { ...resultContext, interrupted: true },
        tc,
        result,
        toolStartedAt,
        decision.risk || "read",
        decision.action,
        recovery,
      );
    } finally {
      await effects?.recordChanges(result);
    }
    if (pending)
      throw new Error(
        "The tool was still executing when the turn stopped. Review its workspace changes before continuing.",
      );

    return { kind: "interrupted" };
  }
  if (
    verificationInputs && result.ok
    && result.metadata?.terminalSuccess === "cumcm-finalizer"
    && result.metadata.verificationEvidence === true
  ) {
    // The finalizer validates the delivery it generates before returning.
    verificationInputs = await host.captureVerificationInputs();
  }
  let finalResult = result;
  if (!skipToolExecution) {
    const postToolHooks = await host.runLifecycleHooks(
      result.ok ? "postToolUse" : "postToolFailure",
      {
        sessionId: host.state.sessionId,
        attempt: host.state.attemptCount,
        toolName: tc.name,
        filePath: targetPath,
        agentRole: host.options.agent?.role,
        status: result.ok ? "success" : "failure",
      },
    );
    if (!postToolHooks.ok) {
      finalResult = {
        ok: false,
        error: postToolHooks.output
          || `A blocking post-tool hook failed for ${tc.name}.`,
      };
    }
  }

  finalResult = await checkEdits(host, tc, edit, evalArgsRecord, finalResult);
  const stale = finalResult.ok && finalResult.metadata?.verificationEvidence === true
    ? await host.checkVerificationInputs(verificationInputs)
    : undefined;
  if (stale) finalResult = { ok: false, error: stale };
  else await effects?.recordChanges(result);

  if (tc.name === "run_tests") {
    const isVerificationEvidence = finalResult.metadata?.verificationEvidence === true;
    if (!finalResult.ok) {
      host.verification.record(false, undefined, stale);
    } else if (isVerificationEvidence) {
      host.verification.record(true, verificationInputs);
    } else {
      host.interaction.showText(
        picocolors.yellow(
          "  ⚠ Command succeeded, but it is not a recognized standalone verification command and does not satisfy the completion gate.",
        ),
      );
    }
  }

  const terminalSuccess = finalResult.ok
      && tc.name === "run_tests"
      && finalResult.metadata?.verificationEvidence === true
      && finalResult.metadata.terminalSuccess === "cumcm-finalizer"
    ? "cumcm-finalizer"
    : undefined;
  recordAgentToolResult(
    resultContext,
    tc,
    finalResult,
    toolStartedAt,
    decision.risk || "read",
    decision.action,
    recovery,
  );
  if (finalResult.ok) {
    if (targetPath && workspaceTargetPath) {
      host.addRelevantFile(targetPath, `Modified by ${tc.name}`);
    }
    if (tc.name === "apply_patch") {
      for (const patchedPath of editTargetPaths(tc.name, evalArgsRecord)) {
        try {
          resolveSafePath(host.cwd, patchedPath);
          host.addRelevantFile(patchedPath, "Modified by apply_patch");
        } catch {
          // Ignore paths outside workspace boundary unless valid.
        }
      }
    }
  }

  return { kind: "returned", result: finalResult, terminalSuccess };
}
