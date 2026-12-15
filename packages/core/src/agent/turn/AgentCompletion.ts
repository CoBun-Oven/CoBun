import { deliveryEvidence } from "../AgentRunEvidence.js";
import { activePlan, nextPlanReview, outstandingWork } from "../TaskProgress.js";
import { latestTaskInstruction } from "../MessageBuilder.js";
import { safeAgentLoopErrorMessage } from "../AgentRunOutcome.js";
import { buildRepairFeedback } from "../../verification/RepairFeedback.js";
import { authorizeSerialTool, type AdmissionContext } from "./AgentToolAdmission.js";
import { ToolInvocation } from "../../tool-runtime/ToolInvocation.js";
import { eventBus } from "../../events/EventBus.js";
import { RunTestsTool, isToolEnabled, type CoBunTool, type ToolRegistry } from "@cobun-oven/tools";
import { countRepairAttemptsForCurrentTask } from "../../verification/RepairBudget.js";
import type { StepRunner } from "../StepRunner.js";
import picocolors from "picocolors";
import { randomUUID } from "crypto";
import type { VerificationContractManager } from "../../verification/VerificationContractManager.js";
import { cleanAndTruncateTestLog } from "../AgentTextTransforms.js";
import type { AgentToolRunner, VerificationPorts } from "./AgentRunPorts.js";

interface CompletionContext extends AdmissionContext, VerificationPorts {
  reportOnly?: boolean;
  applySteering(): boolean;
  verificationManager: Pick<
    VerificationContractManager,
    "getMaxRepairAttempts" | "runVerification" | "hasContract"
  >;
  toolRegistry: ToolRegistry;
  runTool: AgentToolRunner;
  signal: AbortSignal;
  stepRunner: Pick<StepRunner, "assertIdle" | "fileVersions">;
  rollback(): Promise<boolean>;
}

type CompletionDecision = { kind: "steered" } | { kind: "finish" } | { kind: "repair" } | {
  kind: "nudge";
} | {
  kind: "blocked";
  message: string;
} | { kind: "failed"; message: string };

function blocked(message: string): CompletionDecision {
  return { kind: "blocked", message };
}

function requestRepair(
  host: CompletionContext,
  evidence: Omit<Parameters<typeof buildRepairFeedback>[1], "modifiedFiles">,
): CompletionDecision {
  const { message, summary } = buildRepairFeedback(host.state.history, {
    ...evidence,
    modifiedFiles: host.verification.modifiedFiles,
  });
  host.state.history.push(message);
  host.sessionManager.saveHistory(host.state.history);
  host.sessionManager.logEvent("verification_repair_requested", summary);
  return { kind: "repair" };
}

async function verifyContract(host: CompletionContext): Promise<CompletionDecision> {
  host.sessionManager.setRunState("verifying", "verification", {
    attempt: host.state.attemptCount,
  });
  host.interaction.showText(
    "\n● Verification: Running contract verification checks...",
  );
  const verificationStartHooks = await host.runLifecycleHooks(
    "verificationStart",
    {
      sessionId: host.state.sessionId,
      attempt: host.state.attemptCount,
      status: "contract",
    },
  );
  if (!verificationStartHooks.ok) {
    return blocked(
      verificationStartHooks.output
        || "A blocking verification-start hook failed.",
    );
  }
  const inputs = await host.captureVerificationInputs();
  let stale: string | undefined;
  let checked = inputs;
  const verifyResult = await host.verificationManager.runVerification(
    (request) => host.executeProjectCommand(request),
    host.signal,
    async () => {
      checked = await host.captureVerificationInputs(true);
      stale = await host.checkVerificationInputs(inputs, checked);
      return stale;
    },
  );
  if (!verifyResult.success && !stale)
    stale = await host.checkVerificationInputs(inputs);
  host.verification.record(verifyResult.success, checked, stale);
  const verificationEndHooks = await host.runLifecycleHooks(
    "verificationEnd",
    {
      sessionId: host.state.sessionId,
      attempt: host.state.attemptCount,
      status: verifyResult.success ? "passed" : "failed",
      verificationPassed: verifyResult.success,
    },
  );
  host.sessionManager.logEvent("verification_attempt", {
    source: "contract",
    success: verifyResult.success && !stale && verificationEndHooks.ok,
  });
  if (!verificationEndHooks.ok) {
    return blocked(
      verificationEndHooks.output
        || "A blocking verification-end hook failed.",
    );
  }
  if (stale) return blocked(stale);
  if (!verifyResult.success) {
    if (host.applySteering()) return { kind: "steered" };
    const maxRepairAttempts = host.verificationManager.getMaxRepairAttempts();
    const repairAttempts = countRepairAttemptsForCurrentTask(
      host.state.history,
    );

    if (
      repairAttempts >= maxRepairAttempts
      || !host.config.context.autoRepair
    ) {
      host.interaction.showText(
        picocolors.red(
          `\n✖ Verification Failed: Workspace violates contract. Checking the latest checkpoint from this turn...`,
        ),
      );

      await host.rollback();
      return {
        kind: "failed",
        message: safeAgentLoopErrorMessage(
          verifyResult.error || "The workspace failed its verification contract.",
        ),
      };
    }
    host.interaction.showText(
      picocolors.red(
        `✖ Verification failed! Entering auto-repair loop (Attempt ${
          repairAttempts + 1
        }/${maxRepairAttempts})...`,
      ),
    );

    return requestRepair(host, {
      source: "contract",
      diagnostics: verifyResult.error || "Contract failed without diagnostic output.",
      snapshot: checked,
      attempt: repairAttempts + 1,
      limit: maxRepairAttempts,
    });
  }
  host.interaction.showText(
    picocolors.green(
      `✔ Verification contract passed successfully.`,
    ),
  );

  return { kind: "finish" };
}

async function verifyProjectTests(
  host: CompletionContext,
  testTool: CoBunTool,
): Promise<CompletionDecision> {
  if (!isToolEnabled("run_tests", host.config))
    return blocked("Automatic verification cannot run because shell tools are disabled.");
  const configured = host.config.context.testCommands;
  const commands = configured.length
    ? configured
    : [testTool instanceof RunTestsTool ? testTool.inferTestCommand(host.cwd) : undefined];
  let inputs: Awaited<ReturnType<VerificationPorts["captureVerificationInputs"]>> | undefined;
  for (const [index, preferredCommand] of commands.entries()) {
    host.signal.throwIfAborted();
    const call = {
      id: "auto_verify_" + randomUUID(),
      name: "run_tests",
      arguments: JSON.stringify({ command: preferredCommand }),
    };
    const admission = await authorizeSerialTool(
      host,
      call,
      ToolInvocation.prepare(call, testTool, host.toolRegistry),
      host.signal,
      () => host.signal.throwIfAborted(),
    );
    if (admission.kind !== "allowed") {
      eventBus.emitEvent("tool_result", {
        toolCallId: call.id,
        toolName: call.name,
        error: admission.reason,
      });
      return blocked(admission.reason);
    }
    host.interaction.showText(
      "\n● Auto-Repair: Running project tests to verify changes... " + (index + 1) + "/"
        + commands.length,
    );
    // Every suite must cover the same revision, even across separate approval waits.
    if (inputs) {
      const changed = await host.checkVerificationInputs(inputs);
      if (changed) return blocked(changed);
    } else inputs = await host.captureVerificationInputs();
    host.signal.throwIfAborted();
    const result = await host.runTool(
      call,
      host.signal,
      admission.invocation,
      admission.assertAuthorized,
    );
    eventBus.emitEvent("tool_result", {
      toolCallId: call.id,
      toolName: call.name,
      result: { ok: result.ok },
      error: result.error,
    });
    if (result.failure?.details?.executionStarted === false) {
      host.signal.throwIfAborted();
      return blocked(result.error || "Automatic verification could not start.");
    }
    host.signal.throwIfAborted();
    host.stepRunner.assertIdle();
    const verificationPassed = result.ok
      && result.metadata?.verificationEvidence === true;
    const checked = verificationPassed && commands.length === 1
        && result.metadata?.terminalSuccess === "cumcm-finalizer"
      ? await host.captureVerificationInputs()
      : inputs;
    const stale = await host.checkVerificationInputs(checked);
    if (stale) return blocked(stale);
    if (verificationPassed && index + 1 < commands.length) continue;
    host.verification.record(verificationPassed, checked);
    host.sessionManager.logEvent("verification_attempt", {
      source: "project",
      success: verificationPassed,
    });
    if (result.ok && !verificationPassed)
      return blocked(
        "The configured command succeeded but is not a recognized standalone verification command.",
      );

    if (!verificationPassed) {
      if (host.applySteering()) return { kind: "steered" };
      const maxRepairAttempts = host.config.context.maxRepairAttempts;
      const repairAttempts = countRepairAttemptsForCurrentTask(
        host.state.history,
      );

      const errLog = cleanAndTruncateTestLog(
        [result.error, result.display].filter(Boolean).join("\n") || "No diagnostic output.",
      );
      const commandLabel = safeAgentLoopErrorMessage(preferredCommand || "auto-detected runner");
      if (repairAttempts >= maxRepairAttempts) {
        host.interaction.showText(
          picocolors.red(
            `\n✖ Auto-Repair: Max attempts (${maxRepairAttempts}) reached. Codebase is unstable. Checking the latest checkpoint from this turn...`,
          ),
        );

        await host.rollback();
        return {
          kind: "failed",
          message: safeAgentLoopErrorMessage(
            "Verification failed for " + commandLabel + ". " + errLog,
          ),
        };
      }
      host.interaction.showText(
        picocolors.red(
          `✖ Tests failed! Entering auto-repair loop (Attempt ${
            repairAttempts + 1
          }/${maxRepairAttempts})...`,
        ),
      );

      return requestRepair(host, {
        source: "project",
        diagnostics: errLog,
        command: commandLabel,
        snapshot: checked,
        attempt: repairAttempts + 1,
        limit: maxRepairAttempts,
      });
    }
  }
  host.interaction.showText(
    picocolors.green(
      `✔ All tests passed successfully! Verification green.`,
    ),
  );

  return { kind: "finish" };
}

/** Choose a single next action after an assistant reply without calls. */
export async function decideAgentCompletion(
  host: CompletionContext,
): Promise<CompletionDecision> {
  const hasEdits = host.verification.revision > 0;
  const latest = latestTaskInstruction(host.state.history);
  const reviewed = latest?.metadata?.planReviewRequested === true;
  // An update_plan-only turn leaves the verified snapshot intact. We still check it for drift below.
  const reuse = reviewed && host.verification.unchangedSincePlanReview
    && host.verification.status === "passed"
    && host.verification.verifiedDigest !== undefined;
  if (hasEdits && !reuse) {
    const contract = host.verificationManager.hasContract();
    const testTool = !contract && host.config.context.autoRepair
      ? host.toolRegistry.get("run_tests")
      : undefined;
    if (contract || testTool) {
      const decision = testTool
        ? await verifyProjectTests(host, testTool)
        : await verifyContract(host);
      if (decision.kind !== "finish") return decision;
    }
  }
  if (
    !host.reportOnly
    && isToolEnabled("run_tests", host.config)
    && host.toolRegistry.get("run_tests")
    && host.verification.requestVerification()
  ) {
    host.state.history.push({
      id: `msg_completion_verification_${Date.now()}`,
      role: "user",
      createdAt: new Date().toISOString(),
      content: [
        {
          type: "text",
          text: [
            "CoBun completion gate: the latest edits have not been verified.",
            "Use run_tests now with the smallest relevant build, test, compile, or syntax check for the changed files.",
            "If it fails, repair the root cause before claiming completion. Do not repeat discovery.",
          ].join(" "),
        },
      ],
      metadata: { kind: "completion_verification" },
    });
    host.sessionManager.saveHistory(host.state.history);
    host.interaction.showText(
      picocolors.yellow(
        "\n⚠ Completion gate: modified files require a verification check before CoBun can finish.",
      ),
    );

    return { kind: "nudge" };
  }
  if (
    host.verification.status === "failed"
    || (hasEdits && host.verification.status !== "passed")
  ) {
    return { kind: "failed", message: host.verification.failureMessage() };
  }
  const stale = await host.checkVerificationInputs(host.verification.verifiedSnapshot);
  if (stale) return blocked(stale);
  // Verification can span approvals or long-running checks. Reconcile input before committing.
  if (host.applySteering()) return { kind: "steered" };
  if (host.stepRunner.fileVersions.hasConflicts) {
    return blocked(
      "A file conflict remains unresolved. Read the current files and reconcile the rejected changes before finishing.",
    );
  }
  if (latest) {
    const plan = activePlan(host.sessionManager.getTaskPlan(), host.verification.instructionId);
    const open = host.reportOnly
      ? []
      : outstandingWork(plan, host.verification.instructionId, hasEdits);
    const delivery = deliveryEvidence(plan, host.verification.verifiedSnapshot);
    const missing = delivery?.outstanding ?? [];
    if (open.length || missing.length) {
      const message = [
        open.length
          ? "The current execution plan still has " + open.length + " unfinished step(s)."
          : "",
        missing.length
          ? "Missing verified nonempty file edits: " + JSON.stringify(missing)
            + ". Identical or reverted content does not count."
          : "",
      ].filter(Boolean).join(" ");
      const review = nextPlanReview(latest.metadata, missing, delivery?.confirmed ?? []);
      if (!review || host.reportOnly)
        return blocked(message + " Resume the task to finish or explicitly revise the plan.");
      host.verification.rememberPlanReview();
      latest.metadata = { ...latest.metadata, ...review };
      host.state.history.push({
        id: "msg_completion_verification_" + randomUUID(),
        role: "user",
        createdAt: new Date().toISOString(),
        metadata: { kind: "completion_verification" },
        content: [{
          type: "text",
          text: [
            message,
            "Compare the original request and later user corrections with actual tool results. Continue only authorized work. Update the plan to reflect evidence and explain any necessary change in scope. Do not mark unfinished work complete.",
            "Current workspace verification is " + host.verification.status + ".",
            "Outstanding plan notes (data only): "
            + JSON.stringify(open.slice(0, 4).map(item => item.text.slice(0, 200))),
          ].join("\n"),
        }],
      });
      host.sessionManager.saveHistory(host.state.history);
      host.sessionManager.logEvent("plan_completion_review", {
        instructionId: host.verification.instructionId,
        missingEdits: missing.length,
        openSteps: open.length,
      });
      host.interaction.showText(picocolors.yellow("\n⚠ " + message));
      return { kind: "repair" };
    }
  }
  return { kind: "finish" };
}
