import { runForegroundProcess } from "@cobun-oven/shared";
import { sandboxInvocation } from "@cobun-oven/sandbox";
import type { ToolContext, ToolFailure } from "../types.js";
import {
  buildToolChildEnvironment,
  buildToolProcessSandboxPolicy,
} from "../runtime/toolEnvironment.js";
import { resolveCommandShellInvocation } from "./commandShell.js";
import { PROCESS_OUTPUT_MAX_BYTES } from "./processLimits.js";

export const foregroundExecutionContract = {
  version: 2,
  readOnly: false,
  idempotent: false,
  concurrency: "exclusive",
  cancellation: "managed-process",
} as const;

/** Resolve command, environment and isolation together for interactive and agent runs. */
export function prepareShellCommand(command: string, ctx: Pick<ToolContext, "cwd" | "config">) {
  if (ctx.config?.tools.bash.enabled === false)
    throw new Error("Shell commands are disabled by configuration.");
  const invocation = resolveCommandShellInvocation(command);
  const env = buildToolChildEnvironment(ctx);
  const sandboxed = sandboxInvocation(invocation, {
    cwd: ctx.cwd,
    ...buildToolProcessSandboxPolicy(ctx),
    environment: env,
  });
  return { sandboxed, invocation, env };
}

/** Run the selected native shell under the tool's configured environment and sandbox policy. */
export async function runForegroundCommand(command: string, ctx: ToolContext, timeoutMs: number) {
  await ctx.services?.workspaceFence?.wait(ctx.abortSignal);
  ctx.assertCommandAuthorized?.();
  const { sandboxed, invocation, env } = prepareShellCommand(command, ctx);
  const result = await runForegroundProcess(sandboxed.file, sandboxed.args, {
    workspaceFence: ctx.services?.workspaceFence,
    cwd: ctx.cwd,
    env,
    timeoutMs,
    signal: ctx.abortSignal,
    maxOutputBytes: PROCESS_OUTPUT_MAX_BYTES,
  });
  return { result, sandboxed, invocation };
}

/** Preserve uncertainty if the process owner lost its result after dispatch. */
export function foregroundFailure(
  result: Pick<Awaited<ReturnType<typeof runForegroundProcess>>, "outcomeUnknown" | "timedOut">,
  timeoutMs: number,
): ToolFailure | undefined {
  if (result.outcomeUnknown)
    return {
      code: "outcome_unknown",
      retryable: false,
      message: "The command may have run. Inspect its effects before retrying.",
      details: { executionStarted: true, executionSettled: false },
    };
  if (result.timedOut)
    return {
      code: "timeout",
      retryable: false,
      message: `Command timed out after ${timeoutMs}ms.`,
      details: { timeoutMs, executionStarted: true, executionSettled: true },
    };
  return undefined;
}
