import type { ToolResult } from "@cobun-oven/tools";
import { sanitizeExternalErrorMessage, type ToolRisk } from "@cobun-oven/shared";
import { McpInputRequiredError, McpJsonRpcError } from "./McpProtocol.js";

/** Per wire attempt, including task creation. Never share between simultaneous calls. */
export interface McpToolDispatch {
  phase: "not_sent" | "sent" | "rejected";
}

/** Network cancellation can lose a receipt after a remote tool committed its effects. */
export class McpToolDispatchError extends Error {
  constructor(public readonly outcome: "not_sent" | "unknown" | "rejected", cause: unknown) {
    super(sanitizeExternalErrorMessage(cause, { singleLine: true }));
    this.name = cause instanceof Error && cause.name === "AbortError"
      ? "AbortError"
      : "McpToolDispatchError";
  }
}

/** Only explicit pre-execution protocol refusals permit treating a failed call as rejected. */
function isMcpToolRejection(error: unknown): boolean {
  return error instanceof McpJsonRpcError
    && [-32700, -32600, -32601, -32602, -32020, -32042].includes(error.code);
}

/** Keep parsing inside the attempt: receiving bytes alone does not establish a tool result. */
export async function runMcpToolRequest<T>(
  operation: (dispatch: McpToolDispatch) => Promise<T>,
): Promise<T> {
  const dispatch: McpToolDispatch = { phase: "not_sent" };
  try {
    return await operation(dispatch);
  } catch (error) {
    if (isMcpToolRejection(error) || error instanceof McpInputRequiredError) throw error;
    throw new McpToolDispatchError(dispatch.phase === "sent" ? "unknown" : dispatch.phase, error);
  }
}

/** Translate native transport evidence into the agent's public recovery contract. */
export function mcpToolFailure(
  error: unknown,
  risk: ToolRisk,
  received: boolean,
): ToolResult<string> {
  let message = "MCP tool execution failed: "
    + sanitizeExternalErrorMessage(error, { singleLine: true });
  if (error instanceof McpInputRequiredError) return { ok: false, error: message };
  const outcome = received ? "unknown" : error instanceof McpToolDispatchError
    ? error.outcome
    : isMcpToolRejection(error)
    ? "rejected"
    : "unknown";
  if (outcome === "unknown" && risk === "read") return { ok: false, error: message };
  const unknown = outcome === "unknown";
  if (unknown)
    message += " The remote tool may have made changes. Inspect its effects before retrying.";
  return {
    ok: false,
    error: message,
    failure: {
      code: unknown ? "outcome_unknown" : outcome === "rejected" ? "mcp_rejected" : "mcp_not_sent",
      retryable: false,
      message,
      details: { executionStarted: unknown, executionSettled: !unknown },
    },
  };
}
