import type { VerificationSnapshot } from "../../verification/VerificationWorkspace.js";
import { redactAuditText } from "@cobun-oven/session";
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
    | "getMaxRepairAttempts"
    | "runVerification"
    | "hasContract"
    | "hasFileRulesOnly"
    | "requiresChanges"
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

async function endContract(
  host: CompletionContext,
  passed: boolean,
): Promise<CompletionDecision | undefined> {
  const verificationEndHooks = await host.runLifecycleHooks(
    "verificationEnd",
    {
      sessionId: host.state.sessionId,
      attempt: host.state.attemptCount,
      status: passed ? "passed" : "failed",
      verificationPassed: passed,
    },
  );
  if (!verificationEndHooks.ok) {
    return blocked(
      verificationEndHooks.output
        || "A blocking verification-end hook failed.",
    );
  }
  return undefined;
}

function combinedRepairLimit(host: CompletionContext): number {
  return Math.min(
    host.config.context.maxRepairAttempts,
    host.verificationManager.getMaxRepairAttempts(),
  );
}

async function verifyContract(
  host: CompletionContext,
  projectTests?: CoBunTool,
): Promise<CompletionDecision> {
  host.sessionManager.setRunState("verifying", "verification", {
    attempt: host.state.attemptCount,
  });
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
  if (projectTests) {
    const decision = await verifyProjectTests(host, projectTests, inputs);
    if (decision.kind !== "finish") return decision;
    if (host.applySteering()) return await endContract(host, false) ?? { kind: "steered" };
  }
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
  const veto = await endContract(host, verifyResult.success && !stale);
  host.sessionManager.logEvent("verification_attempt", {
    source: "contract",
    success: verifyResult.success && !stale && !veto,
  });
  if (veto) return veto;
  if (stale) return blocked(stale);
  if (!verifyResult.success) {
    if (host.applySteering()) return { kind: "steered" };
    const maxRepairAttempts = projectTests
      ? combinedRepairLimit(host)
      : host.verificationManager.getMaxRepairAttempts();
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

interface ProjectFailure {
  kind: "testFailure";
  checked: VerificationSnapshot;
  errLog: string;
  commandLabel: string;
}

async function verifyProjectTests(
  host: CompletionContext,
  testTool: CoBunTool,
  contractInputs?: VerificationSnapshot,
): Promise<CompletionDecision> {
  const check = await runProjectTests(host, testTool, contractInputs);
  if (check.kind === "finish") return check;
  if (contractInputs) {
    const veto = await endContract(host, false);
    if (veto) return veto;
  }
  if (check.kind !== "testFailure") return check;
  if (host.applySteering()) return { kind: "steered" };
  const { errLog, commandLabel, checked } = check;
  const maxRepairAttempts = contractInputs
    ? combinedRepairLimit(host)
    : host.config.context.maxRepairAttempts;
  const repairAttempts = countRepairAttemptsForCurrentTask(host.state.history);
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

async function runProjectTests(
  host: CompletionContext,
  testTool: CoBunTool,
  contractInputs?: VerificationSnapshot,
): Promise<CompletionDecision | ProjectFailure> {
  if (!isToolEnabled("run_tests", host.config))
    return blocked("Automatic verification cannot run because shell tools are disabled.");
  const configured = host.config.context.testCommands;
  const commands = configured.length
    ? configured
    : [testTool instanceof RunTestsTool ? testTool.inferTestCommand(host.cwd) : undefined];
  let inputs = contractInputs;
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
    // Publish a single success only after both checks cover the same workspace.
    if (verificationPassed && contractInputs) return { kind: "finish" };
    host.verification.record(verificationPassed, checked);
    host.sessionManager.logEvent("verification_attempt", {
      source: "project",
      success: verificationPassed,
    });
    if (result.ok && !verificationPassed)
      return blocked(
        "The configured command succeeded but is not a recognized standalone verification command.",
      );

    if (!verificationPassed)
      return {
        kind: "testFailure",
        checked,
        errLog: cleanAndTruncateTestLog(
          [result.error, result.display].filter(Boolean).join("\n") || "No diagnostic output.",
        ),
        commandLabel: safeAgentLoopErrorMessage(preferredCommand || "auto-detected runner"),
      };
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
  if (host.applySteering()) return { kind: "steered" };
  if (host.stepRunner.fileVersions.hasConflicts)
    return blocked(
      "A file conflict remains unresolved. Read the current files and reconcile the rejected changes before finishing.",
    );
  // Do not run project commands or roll back an untouched workspace. Give an
  // explicit delivery contract one chance to recover within the existing budget.
  if (!hasEdits && host.verificationManager.requiresChanges) {
    const message = "The task requires changed files, but no workspace edit was recorded.";
    if (
      host.reportOnly || latest?.metadata?.planningOnly || !host.config.context.autoRepair
      || combinedRepairLimit(host) < 1 || countRepairAttemptsForCurrentTask(host.state.history) > 0
    ) return blocked(message);
    return requestRepair(host, {
      source: "contract",
      diagnostics: message
        + " Check the latest instructions. Apply only the requested changes if still authorized. If blocked, report why. Do not make unrelated edits.",
      snapshot: await host.captureVerificationInputs(),
      attempt: 1,
      limit: 1,
    });
  }
  if (hasEdits && !reuse) {
    const contract = host.verificationManager.hasContract();
    const fileRules = contract && host.verificationManager.hasFileRulesOnly()
      && host.config.context.autoRepair && host.config.context.testCommands.length > 0;
    const testTool = (!contract || fileRules) && host.config.context.autoRepair
      ? host.toolRegistry.get("run_tests")
      : undefined;
    if (fileRules && !testTool) return blocked("Configured project checks require run_tests.");
    if (contract || testTool) {
      if (contract)
        host.interaction.showText("\n● Verification: Running contract verification checks...");
      // An absent write is sufficient to request work, never sufficient to certify delivery.
      if (latest && !reviewed && !host.reportOnly) {
        const preflight = reviewPlan(host, latest, true);
        if (preflight.kind !== "finish") return preflight;
      }
      const decision = testTool && !contract
        ? await verifyProjectTests(host, testTool)
        : await verifyContract(host, testTool);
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
  return latest ? reviewPlan(host, latest, false) : { kind: "finish" };
}

function reviewPlan(
  host: CompletionContext,
  latest: NonNullable<ReturnType<typeof latestTaskInstruction>>,
  preflight: boolean,
): CompletionDecision {
  const hasEdits = host.verification.revision > 0;
  const plan = activePlan(host.sessionManager.getTaskPlan(), host.verification.instructionId);
  const open = host.reportOnly
    ? []
    : outstandingWork(plan, host.verification.instructionId, hasEdits);
  const delivery = deliveryEvidence(plan, host.verification.verifiedSnapshot);
  const recorded = preflight && plan?.binding?.purpose === "execution"
    ? new Set(host.verification.modifiedFiles)
    : undefined;
  const missing = recorded
    ? (plan?.binding?.deliverables ?? []).filter(path => !recorded.has(path)).map(redactAuditText)
    : delivery?.outstanding ?? [];
  if (preflight && !missing.length) return { kind: "finish" };
  if (preflight && host.applySteering()) return { kind: "steered" };
  if (open.length || missing.length) {
    const message = [
      preflight ? "Complete all promised edits before verification." : "",
      open.length
        ? "The current execution plan still has " + open.length + " unfinished step(s)."
        : "",
      missing.length
        ? "Missing verified nonempty file edits: " + JSON.stringify(missing)
          + ". Identical or reverted content does not count."
        : "",
    ].filter(Boolean).join(" ");
    const review = nextPlanReview(
      latest.metadata,
      missing,
      delivery?.confirmed ?? [],
      !delivery && plan?.binding?.purpose === "execution"
        ? {
          steps: open.map(item => item.id),
          files: host.verification.status === "passed" && host.verification.verifiedSnapshot
              && "digest" in host.verification.verifiedSnapshot
            ? host.verification.verifiedSnapshot.nonEmptyEdits ?? []
            : [],
        }
        : undefined,
    );
    if (!review || host.reportOnly)
      return blocked(message + " Resume the task to finish or explicitly revise the plan.");
    if (!preflight) host.verification.rememberPlanReview();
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
      preflight,
      missingEdits: missing.length,
      openSteps: open.length,
    });
    host.interaction.showText(picocolors.yellow("\n⚠ " + message));
    return { kind: "repair" };
  }
  return { kind: "finish" };
}
