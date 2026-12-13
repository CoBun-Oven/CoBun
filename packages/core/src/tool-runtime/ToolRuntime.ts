import { redactSecrets } from "@cobun-oven/shared";
import {
  contractFailure,
  isReadOnlyTool,
  isToolEnabled,
  resolveToolExecutionContract,
  validateToolResult,
  type ToolContext,
  type CoBunTool,
  type ToolResult,
} from "@cobun-oven/tools";
import { mergeReportedToolUsage } from "./ExternalToolUsage.js";
import { ToolBinding } from "./ToolInvocation.js";
import { ToolScheduler } from "./ToolScheduler.js";
import { startToolDeadline, toolTimeoutMs, waitForManagedShutdown } from "./ToolDeadline.js";

interface ExecutionChecks {
  isCurrent?: () => boolean;
  beforeExecute?: () => void;
  onSettled?: (result: ToolResult, detached: boolean) => void | Promise<void>;
}

/** Distinguish a local rejection from a call whose effects still need reconciliation. */
export function rejectBeforeExecution(
  code: "cancelled" | "unavailable" | "invalid_input",
  message: string,
): ToolResult<never> {
  return contractFailure(code, message, false, { executionStarted: false, executionSettled: true });
}

function messageOf(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error));
}

/** Execute an already validated operation. Task and Chat share deadlines, receipts and cancellation. */
export class ToolRuntime {
  private readonly scheduler = new ToolScheduler();

  public hasPendingExecutions(): boolean {
    return this.scheduler.busy;
  }
  public whenIdle(): Promise<void> {
    return this.scheduler.whenIdle();
  }

  /** Return promptly on cancellation while retaining ownership through actual settlement. */
  public async run<Input>(
    tool: CoBunTool<Input>,
    input: Input,
    context: ToolContext,
    checks: ExecutionChecks = {},
  ): Promise<ToolResult> {
    const { name } = tool;
    const cancelled = () =>
      rejectBeforeExecution("cancelled", "Tool execution was cancelled before it started.");
    if (context.abortSignal?.aborted) return cancelled();
    const contract = { ...resolveToolExecutionContract(tool) };
    const output = { name, execution: tool.execution && { ...tool.execution } };
    const binding = new ToolBinding(tool);
    const timeoutMs = toolTimeoutMs(name, input, contract.timeoutMs, context.config);
    const lease = this.scheduler.acquire(tool);
    if (!lease.ok) return rejectBeforeExecution("unavailable", lease.reason);
    const deadline = startToolDeadline(timeoutMs, context.abortSignal);
    let started = false;
    let returned = false;
    let detached = false;
    let usage: Record<string, unknown> | undefined;
    const preserveUsage = (result: ToolResult) => mergeReportedToolUsage(name, result, usage);
    const changed = () =>
      rejectBeforeExecution(
        "unavailable",
        `Tool "${name}" or its arguments changed after approval. Request its current definition before retrying.`,
      );
    const dispatch = async () => {
      const { signal } = deadline;
      if (signal.aborted) return cancelled();
      if ((!contract.readOnly || !isReadOnlyTool(tool)) && context.services?.workspaceFence)
        await context.services.workspaceFence.wait(signal);
      if (signal.aborted) return cancelled();
      if (checks.isCurrent && !checks.isCurrent()) return changed();
      if (checks.beforeExecute) {
        try {
          checks.beforeExecute();
        } catch (error) {
          return rejectBeforeExecution("unavailable", messageOf(error));
        }
        if (signal.aborted) return cancelled();
        if (checks.isCurrent && !checks.isCurrent()) return changed();
      }
      if (!isToolEnabled(name, context.config))
        return rejectBeforeExecution("unavailable", `Tool "${name}" is disabled by configuration.`);
      if (!binding.matches()) return changed();
      started = true;
      return tool.execute(input, {
        ...context,
        abortSignal: signal,
        assertCommandAuthorized: () => {
          signal.throwIfAborted();
          if (
            !binding.matches() || !isToolEnabled(name, context.config)
            || (checks.isCurrent && !checks.isCurrent())
          )
            throw new Error("Tool is no longer available.");
          checks.beforeExecute?.();
          context.assertCommandAuthorized?.();
        },
        reportUsage: metadata => {
          usage = mergeReportedToolUsage(name, { ok: true, metadata: usage }, metadata).metadata;
          context.reportUsage?.(metadata);
        },
      });
    };

    // Settlement belongs to the actual execution, independent of who wins the deadline race.
    const execution = Promise.resolve().then(dispatch)
      .then(result => started ? validateToolResult(output, result) : result)
      .catch((error: unknown) =>
        !started ? rejectBeforeExecution("unavailable", messageOf(error)) : contractFailure(
          "execution_error",
          "Tool execution threw exception: " + messageOf(error),
          false,
          { executionStarted: started, executionSettled: true },
        )
      )
      .then(async result => {
        returned = true;
        try {
          const settled = preserveUsage(result);
          const pending = checks.onSettled?.(settled, detached);
          if (pending) await pending;
          return { kind: "result" as const, result: settled };
        } finally {
          lease.release();
        }
      });
    try {
      let outcome = await Promise.race([execution, deadline.cancellation]);
      if (deadline.cause && contract.cancellation === "managed-process" && !returned)
        outcome = await waitForManagedShutdown<typeof outcome>(execution, outcome);
      // Once a receipt has started, a concurrent abort cannot hide persistence errors
      // or let the caller publish a final status before the receipt is durable.
      if (returned && outcome.kind !== "result") outcome = await execution;
      if (!deadline.cause && outcome.kind === "result") return outcome.result;
      detached = started && !returned;
      const timeout = deadline.cause === "timeout" || outcome.kind === "timeout";
      const message = (timeout
        ? `Tool execution timed out after ${timeoutMs}ms.`
        : "Tool execution was cancelled by the user.")
        + (detached ? " The tool is still stopping. Its workspace remains reserved." : "");
      const failure = contractFailure(
        timeout ? "timeout" : "cancelled",
        message,
        timeout && (!started || (returned && contract.idempotent)),
        {
          ...(timeout ? { timeoutMs } : {}),
          executionStarted: started,
          executionSettled: !detached,
        },
      );
      const observed = outcome.kind === "result" ? outcome.result : {};
      return preserveUsage({ ...observed, ...failure });
    } finally {
      deadline.dispose();
    }
  }
}
