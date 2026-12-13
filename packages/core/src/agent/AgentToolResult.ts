import type { CoBunToolCall, CoBunToolResult } from "@cobun-oven/model-providers";
import type { SessionManager } from "@cobun-oven/session";
import { redactSecrets, redactSensitiveValue } from "@cobun-oven/shared";
import type { ToolResult } from "@cobun-oven/tools";
import picocolors from "picocolors";
import { eventBus } from "../events/EventBus.js";
import type { UserInteraction } from "./AgentInteraction.js";
import type { AgentToolTurn } from "./AgentToolTurn.js";
import type { LoopProgressGuard } from "./LoopProgressGuard.js";
import {
  buildToolResultContent,
  TOOL_STATUS_MAX_CHARS,
  truncateToolText,
} from "./ToolResultContent.js";

interface ResultContext {
  interrupted?: boolean;
  turn: Pick<AgentToolTurn, "record">;
  session: Pick<SessionManager, "logEvent" | "recordToolExecution">;
  guard: Pick<LoopProgressGuard, "record">;
  interaction: Pick<UserInteraction, "showText">;
}

/** Commit the model-visible result before writing diagnostics or notifying observers. */
export function recordAgentToolResult(
  context: ResultContext,
  call: CoBunToolCall,
  result: ToolResult,
  startedAt: string,
  risk: string,
  decision: string,
  recovery?: CoBunToolResult["recovery"],
): void {
  const content = buildToolResultContent(call.name, result);
  const nudge = !context.interrupted
    && context.guard.record({ name: call.name, arguments: call.arguments, ok: result.ok, content });
  const disposition = recovery
    ?? (result.failure?.details?.executionStarted === false ? "not_started" : undefined);
  context.turn.record({
    type: "tool_result",
    toolResult: {
      toolCallId: call.id,
      name: call.name,
      content: nudge ? content + "\n\n" + nudge.message : content,
      isError: !result.ok,
      ...(disposition ? { recovery: disposition } : {}),
    },
  });
  context.session.recordToolExecution(
    call.name,
    call,
    result,
    risk,
    decision,
    result.ok ? "success" : "failed",
    { startedAt },
  );
  const display = result.ok && !context.interrupted
    ? redactSecrets(result.display || "")
    : undefined;
  if (!context.interrupted) {
    const statusText = truncateToolText(
      result.ok ? display || "Done" : content,
      TOOL_STATUS_MAX_CHARS,
    );
    context.interaction.showText(
      result.ok
        ? `  ${picocolors.green("✔")} Success: ${picocolors.gray(statusText)}`
        : `  ${picocolors.red("✖")} Failed: ${picocolors.red(statusText)}`,
    );
  }
  eventBus.emitEvent("tool_result", {
    toolCallId: call.id,
    toolName: call.name,
    result: result.ok ? redactSensitiveValue(result.data) : undefined,
    display,
    error: result.ok ? undefined : content,
  });
  if (nudge) {
    context.interaction.showText(picocolors.yellow(
      nudge.reason === "repeated_cycle"
        ? nudge.message
        : `⚠ Loop guard: "${call.name}" repeated ${nudge.repeatCount}× with identical arguments.`,
    ));
    context.session.logEvent("loop_guard_nudge", {
      toolName: call.name,
      reason: nudge.reason,
      repeatCount: nudge.repeatCount,
    });
  }
}
