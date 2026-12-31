import { AgentToolTurn } from "../AgentToolTurn.js";
import { safeAgentLoopErrorMessage, type AgentLoopRunOutcome } from "../AgentRunOutcome.js";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import type { ToolRegistry } from "@cobun-oven/tools";
import type { LoopProgressGuard } from "../LoopProgressGuard.js";
import {
  appendToolVisualObservation,
  collectToolVisualAttachments,
  MAX_TOOL_VISUAL_ATTACHMENTS,
  type ToolVisualAttachment,
} from "../MessageBuilder.js";
import { eventBus } from "../../events/EventBus.js";
import picocolors from "picocolors";
import { randomUUID } from "crypto";
import { recordAgentToolResult } from "../AgentToolResult.js";
import { executeParallelToolBatch, summarizeToolArguments } from "../ParallelToolBatchExecutor.js";
import type { ProposedToolBatch } from "./AgentModelTurn.js";
import { authorizeSerialTool, type AdmissionContext } from "./AgentToolAdmission.js";
import { executeSerialTool, type SerialExecutionContext } from "./SerialToolExecution.js";

interface ToolBatchContext extends SerialExecutionContext, AdmissionContext {
  toolRegistry: ToolRegistry;
  progressGuard: LoopProgressGuard;
  finalResponseOnlyReason: string | null;
  resolveInterruption(mode: "serial" | "parallel"): Promise<AgentLoopRunOutcome | undefined>;
  lockFinalResponse(reason: string): void;
}

/** Own the dispatch cursor and ensure every proposed call receives exactly one durable reply. */
export async function runAgentToolBatch(
  host: ToolBatchContext,
  batch: ProposedToolBatch,
): Promise<AgentLoopRunOutcome | undefined> {
  const {
    toolCallsToExecute,
    toolCallProtocolErrors,
    toolCatalog,
    assistantMsg,
    vision,
    testCommand,
  } = batch;
  host.progressGuard.reads.begin(toolCallsToExecute);
  const toolTurn = new AgentToolTurn(
    toolCallsToExecute,
    host.state.history,
    () => host.sessionManager.saveHistory(host.state.history),
  );
  const markToolState = (
    state: "running" | "awaiting_approval",
    phase: string,
    active: CoBunToolCall,
    admitted?: CoBunToolCall,
  ) => {
    host.sessionManager.setRunState(state, phase, {
      attempt: host.state.attemptCount,
      activeToolCallId: active.id,
      toolDispatch: {
        messageId: assistantMsg.id,
        throughCallId: admitted?.id ?? toolTurn.throughCallId,
      },
    });
    if (admitted) toolTurn.admitThrough(admitted);
  };
  try {
    const rejectInvalidToolCall = (
      toolCall: CoBunToolCall,
      message: string,
      risk = "read",
      startedAt = new Date().toISOString(),
    ): void => {
      const error = safeAgentLoopErrorMessage(message);
      host.interaction.showText(`  ${picocolors.red("✖")} ${error}`);
      toolTurn.record({
        type: "tool_result",
        toolResult: {
          toolCallId: toolCall.id,
          name: toolCall.name,
          content: error,
          recovery: "not_started",
          isError: true,
        },
      });
      eventBus.emitEvent("tool_result", {
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        error,
      });
      host.sessionManager.recordToolExecution(
        toolCall.name,
        toolCall,
        { ok: false, error },
        risk,
        "invalid",
        "failed",
        { startedAt },
      );
    };
    let terminalSuccessReachedThisBatch: string | undefined;
    const batchVisualAttachments: ToolVisualAttachment[] = [];
    const resultContext = {
      turn: toolTurn,
      session: host.sessionManager,
      guard: host.progressGuard,
      interaction: host.interaction,
    };
    const parallelReadBatch = await executeParallelToolBatch({
      toolCalls: toolCallsToExecute,
      protocolErrors: toolCallProtocolErrors,
      finalResponseLocked: Boolean(host.finalResponseOnlyReason),
      abortSignal: host.signal,
      registry: host.toolRegistry,
      catalog: toolCatalog,
      permissionEngine: host.permissionEngine,
      hooks: host.hooks,
      sessionId: host.state.sessionId,
      attempt: host.state.attemptCount,
      stepRunner: { run: host.runTool },
      interaction: host.interaction,
      sessionManager: host.sessionManager,
      sessionCostLabel: host.formatSessionCost(),
      onDispatch: call => markToolState("running", "tool:parallel-read", call, call),
      onResult: (call, result, startedAt, callIndex) => {
        recordAgentToolResult(resultContext, call, result, startedAt, "read", "allow");
        collectToolVisualAttachments(
          batchVisualAttachments,
          call.name,
          result,
          MAX_TOOL_VISUAL_ATTACHMENTS,
          callIndex,
        );
      },
    });
    if (parallelReadBatch) {
      if (parallelReadBatch.interrupted) {
        const outcome = await host.resolveInterruption("parallel");
        if (outcome) return outcome;
      }
      host.stepRunner.assertIdle();
    }
    const serialToolCalls = parallelReadBatch ? [] : toolCallsToExecute;
    for (const tc of serialToolCalls) {
      const toolStartedAt = new Date().toISOString();
      if (terminalSuccessReachedThisBatch || host.finalResponseOnlyReason) {
        rejectInvalidToolCall(
          tc,
          "A trusted finalizer already completed the delivery. Tool execution is locked; return the final delivery report now.",
          "read",
          toolStartedAt,
        );
        continue;
      }
      const argSummary = summarizeToolArguments(tc);
      host.interaction.showText(
        `\n  ${picocolors.cyan("✦")} ${picocolors.bold(picocolors.white(tc.name))} ${
          picocolors.gray(argSummary)
        }`,
      );

      const registeredTool = toolCatalog.get(tc.name);
      const declaredRisk = registeredTool?.risk;
      const protocolError = toolCallProtocolErrors.get(tc.id);
      if (protocolError) {
        rejectInvalidToolCall(
          tc,
          protocolError,
          declaredRisk,
          toolStartedAt,
        );
        continue;
      }
      if (!registeredTool) {
        rejectInvalidToolCall(
          tc,
          toolCatalog.rejection(tc.name) ?? "Tool unavailable.",
          "read",
          toolStartedAt,
        );
        continue;
      }
      const approvalSignal = host.runSignal;
      const admission = await authorizeSerialTool(
        host,
        tc,
        toolCatalog.prepare(tc),
        approvalSignal,
        hookStarting =>
          markToolState(
            "awaiting_approval",
            `tool:${tc.name}`,
            tc,
            hookStarting ? tc : undefined,
          ),
      );
      approvalSignal?.throwIfAborted();
      if (admission.kind === "invalid") {
        rejectInvalidToolCall(tc, admission.reason, declaredRisk, toolStartedAt);
        continue;
      }
      if (admission.kind === "denied") {
        const { decision, reason } = admission;
        toolTurn.record({
          type: "tool_result",
          toolResult: {
            toolCallId: tc.id,
            name: tc.name,
            content: reason,
            recovery: "not_started",
            isError: true,
          },
        });
        host.sessionManager.recordToolExecution(
          tc.name,
          tc,
          null,
          decision.risk || "read",
          decision.action,
          "denied",
          { startedAt: toolStartedAt },
        );
        eventBus.emitEvent("tool_approval", { toolCallId: tc.id, approved: false, reason });
        eventBus.emitEvent("tool_result", {
          toolCallId: tc.id,
          toolName: tc.name,
          error: reason,
        });
        continue;
      }
      if (!admission.invocation.matches(tc, host.toolRegistry)) {
        rejectInvalidToolCall(
          tc,
          "Tool or proposal changed during approval.",
          declaredRisk,
          toolStartedAt,
        );
        continue;
      }
      let running = false;
      const admitExecution = () => {
        host.signal.throwIfAborted();
        if (running) return;
        markToolState("running", `tool:${tc.name}`, tc, tc);
        running = true;
      };

      const execution = await executeSerialTool(host, {
        tc,
        admission,
        toolTurn,
        toolStartedAt,
        resultContext,
        admitExecution,
        testCommand,
      });
      if (execution.kind === "rejected") {
        rejectInvalidToolCall(tc, execution.reason, declaredRisk, toolStartedAt);
        continue;
      }
      if (execution.kind === "interrupted") {
        const outcome = await host.resolveInterruption("serial");
        if (outcome) return outcome;
      }
      if (execution.kind !== "returned") continue;
      const { terminalSuccess, result: finalResult } = execution;
      if (terminalSuccess) {
        terminalSuccessReachedThisBatch = terminalSuccess;
        host.lockFinalResponse(terminalSuccess);
        host.sessionManager.logEvent("terminal_completion_latched", {
          toolName: tc.name,
          kind: terminalSuccess,
        });
      }
      collectToolVisualAttachments(batchVisualAttachments, tc.name, finalResult);
    }

    if (batchVisualAttachments.length > 0 && !terminalSuccessReachedThisBatch) {
      const vid = `msg_tool_visual_${randomUUID().replace(/-/g, "")}`;
      appendToolVisualObservation(
        host.state.history,
        vid,
        batchVisualAttachments,
        vision,
      );
    }

    if (terminalSuccessReachedThisBatch) {
      host.state.history.push({
        id: `msg_terminal_completion_${Date.now()}`,
        role: "user",
        createdAt: new Date().toISOString(),
        content: [
          {
            type: "text",
            text: [
              "CoBun terminal completion contract: the trusted project finalizer succeeded.",
              "Do not call or describe any further tools, edits, probes, builds, or verification.",
              "Return only the concise final delivery report required by the active Skill, using the verified artifacts already present.",
            ].join(" "),
          },
        ],
        metadata: {
          kind: "terminal_completion",
          terminalSuccess: terminalSuccessReachedThisBatch,
          verificationDigest: host.verification.verifiedDigest,
        },
      });
    }
    host.sessionManager.saveHistory(host.state.history);
  } finally {
    toolTurn.close();
  }

  return undefined;
}
