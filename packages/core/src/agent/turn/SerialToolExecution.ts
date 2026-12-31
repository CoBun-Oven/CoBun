import { type EditContext, prepareEdit, checkEdits } from "./ToolEditLifecycle.js";
import { editTargetPaths } from "../AgentAudit.js";
import { resolveSafePath } from "@cobun-oven/shared";
import { acquireWorkspaceWriter } from "./WorkspaceWriter.js";
import { hasUncertainOutcome, trackToolEffects } from "../AgentToolEffects.js";
import type { AgentToolTurn } from "../AgentToolTurn.js";
import { safeAgentLoopErrorMessage } from "../AgentRunOutcome.js";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import { isReadOnlyTool, type ToolResult } from "@cobun-oven/tools";
import type { StepRunner } from "../StepRunner.js";
import picocolors from "picocolors";
import { recordAgentToolResult } from "../AgentToolResult.js";
import type {
  AgentChat,
  AgentToolRunner,
  AgentTurnContext,
  VerificationPorts,
} from "./AgentRunPorts.js";
import type { AdmissionContext, ApprovedTool } from "./AgentToolAdmission.js";
import { prepareCommitTool } from "./AgentCommit.js";

export interface SerialExecutionContext
  extends AgentTurnContext, VerificationPorts, EditContext, Pick<AdmissionContext, "replayGuard">
{
  stepRunner: Pick<StepRunner, "whenIdle" | "hasPendingExecutions" | "assertIdle" | "fileVersions">;
  buildChildProcessEnvironment(): NodeJS.ProcessEnv;
  askSelect(
    message: string,
    options: Array<{ value: string; label: string }>,
  ): Promise<string | null>;
  chatModel: AgentChat;
  runTool: AgentToolRunner;
  formatSessionCost(): string;
  addRelevantFile(path: string, reason: string): void;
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

type SerialResult = { kind: "rejected"; reason: string } | { kind: "skipped" | "interrupted" } | {
  kind: "returned";
  result: ToolResult;
  terminalSuccess?: string;
};

/** Execute one authorized call under a checkpoint, then review and verify its final effects. */
export async function executeSerialTool(
  host: SerialExecutionContext,
  call: SerialCall,
): Promise<SerialResult> {
  if (isReadOnlyTool(call.admission.invocation.tool)) return executeAuthorizedTool(host, call);
  const release = await acquireWorkspaceWriter(host.cwd, host.signal);
  try {
    host.signal.throwIfAborted();
    // The tool binding and policy may have changed while another conversation owned the lock.
    // Recheck before a hook, checkpoint or commit preparation can have side effects.
    try {
      call.admission.revalidate();
    } catch (error) {
      return { kind: "rejected", reason: safeAgentLoopErrorMessage(error) };
    }
    return await executeAuthorizedTool(host, call);
  } finally {
    if (host.stepRunner.hasPendingExecutions())
      void host.stepRunner.whenIdle().then(release, release);
    else release();
  }
}

async function executeAuthorizedTool(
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
  const unstarted = skipToolExecution || result.failure?.details?.executionStarted === false;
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
