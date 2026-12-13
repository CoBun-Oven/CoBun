import { z } from "zod";
import {
  foregroundExecutionContract,
  foregroundFailure,
  runForegroundCommand,
} from "./foregroundCommand.js";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { LogTruncator, redactSecrets } from "@cobun-oven/shared";
import {
  PROCESS_OUTPUT_MAX_BYTES,
  processOutputLimitExceeded,
  readProcessFailureMessage,
  safeProcessFailureMessage,
} from "./processLimits.js";
import {
  guardProcessPolicy,
  buildToolChildEnvironment,
  buildToolProcessSandboxPolicy,
} from "../runtime/toolEnvironment.js";

export const BashInputSchema = z.object({
  command: z.string().min(1).max(100_000),
  timeoutMs: z.number().int().positive().optional(),
  background: z.boolean().optional(),
});

export type BashInput = z.infer<typeof BashInputSchema>;

export interface BashOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  taskId?: string;
  status?: "running";
}

export class BashTool implements CoBunTool<BashInput, BashOutput> {
  name = "bash";
  description = process.platform === "win32"
    ? "Run a command in native Windows PowerShell. The working directory is already the project root: use PowerShell cmdlets and do not prepend cd or use POSIX grep/sed/head/tail/heredoc syntax. A failed result already includes captured stdout/stderr, so diagnose that output instead of rerunning the same command through redirection. Set background=true only for dev servers, watchers, or long builds."
    : "Run a command in non-interactive Bash/POSIX sh. The working directory is already the project root; do not prepend cd. A failed result already includes captured stdout/stderr, so diagnose that output instead of rerunning the same command through redirection. Set background=true only for dev servers, watchers, or long builds.";
  inputSchema = BashInputSchema;
  risk = "execute" as const;
  execution = foregroundExecutionContract;

  /** Changing how long the client waits or where it waits cannot undo a command's effects. */
  recoveryIdentity(input: BashInput, workspaceRoot: string) {
    return { workspaceRoot, command: input.command };
  }

  async execute(
    input: BashInput,
    ctx: ToolContext,
  ): Promise<ToolResult<BashOutput>> {
    const configuredTimeout = ctx.config?.tools?.bash?.timeoutMs;
    const timeoutCap = typeof configuredTimeout === "number"
        && Number.isFinite(configuredTimeout)
      ? Math.max(1000, configuredTimeout)
      : 120000;
    const timeout = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
      ? Math.max(1000, Math.min(input.timeoutMs, timeoutCap))
      : timeoutCap;
    if (input.background) {
      const runtime = ctx.services?.backgroundTasks;
      if (!runtime) {
        return {
          ok: false,
          error: "Background task runtime is unavailable in this execution mode.",
        };
      }
      try {
        ctx.abortSignal?.throwIfAborted();
        const task = await runtime.startCommand({
          beforeSpawn: guardProcessPolicy(ctx, ctx.assertCommandAuthorized),
          signal: ctx.abortSignal,
          command: input.command,
          cwd: ctx.cwd,
          sessionId: ctx.sessionId,
          environment: buildToolChildEnvironment(ctx),
          sandbox: buildToolProcessSandboxPolicy(ctx),
          ...(input.timeoutMs !== undefined ? { timeoutMs: timeout } : {}),
        });
        if (ctx.abortSignal?.aborted) {
          await runtime.killTask(ctx.sessionId, task.id);
          return { ok: false, error: "Background command was interrupted during startup." };
        }
        return {
          ok: true,
          data: {
            stdout: "",
            stderr: "",
            exitCode: null,
            taskId: task.id,
            status: "running",
          },
          display: `Background task started: ${task.id}`,
          metadata: {
            background: true,
            taskId: task.id,
          },
        };
      } catch (error: unknown) {
        return {
          ok: false,
          error: `Background command failed to start: ${
            safeProcessFailureMessage(error instanceof Error ? error.message : String(error))
          }`,
        };
      }
    }
    try {
      const { result, sandboxed, invocation } = await runForegroundCommand(
        input.command,
        ctx,
        timeout,
      );

      const stdout = result.stdout || "";
      const stderr = result.stderr || "";
      const failureMessage = readProcessFailureMessage(result, {
        sandboxBackend: sandboxed.backend,
      });
      const outputLimitExceeded = result.failed && processOutputLimitExceeded(result);
      const exitCode = result.exitCode ?? null;

      const displayStdout = redactSecrets(
        LogTruncator.truncate(stdout, 150, 20000),
      );
      const displayStderr = redactSecrets(
        LogTruncator.truncate(stderr, 150, 20000),
      );
      const truncated = outputLimitExceeded
        || stdout.length !== displayStdout.length
        || stderr.length !== displayStderr.length;

      const display = [
        displayStdout ? `Stdout:\n${displayStdout}` : "",
        displayStderr ? `Stderr:\n${displayStderr}` : "",
        `Exit code: ${exitCode ?? "unavailable"}`,
      ]
        .filter(Boolean)
        .join("\n\n");

      return {
        ok: !result.failed && exitCode === 0,
        data: {
          stdout: displayStdout,
          stderr: displayStderr,
          exitCode,
        },
        display,
        error: result.isCanceled
          ? "Command execution was interrupted by the user."
          : result.timedOut
          ? `Command timed out after ${timeout}ms.`
          : outputLimitExceeded
          ? `Command output exceeded the ${
            PROCESS_OUTPUT_MAX_BYTES / (1024 * 1024)
          } MiB capture limit.`
          : result.exitCode !== undefined && result.exitCode !== 0
          ? `Command exited with non-zero status ${result.exitCode}.`
          : result.failed
          ? `Command failed: ${failureMessage}`
          : undefined,
        failure: foregroundFailure(result, timeout),
        metadata: {
          truncated,
          sandboxBackend: sandboxed.backend,
          sandboxDegraded: sandboxed.degraded,
          sandboxNetworkIsolation: sandboxed.networkIsolation,
          ...(sandboxed.helperDigest
            ? { sandboxHelperDigest: sandboxed.helperDigest }
            : {}),
          ...(sandboxed.helperKeyId
            ? { sandboxHelperKeyId: sandboxed.helperKeyId }
            : {}),
          ...(sandboxed.reason ? { sandboxReason: sandboxed.reason } : {}),
          stdoutChars: stdout.length,
          stderrChars: stderr.length,
          outputLimitExceeded,
          shellDialect: invocation.dialect,
        },
      };
    } catch (error: unknown) {
      if (
        (error instanceof Error && error.name === "AbortError")
        || ctx.abortSignal?.aborted
      ) {
        return {
          ok: false,
          error: `Command execution was interrupted by the user.`,
        };
      }
      return {
        ok: false,
        error: `Command failed to execute or timed out: ${
          safeProcessFailureMessage(error instanceof Error ? error.message : String(error))
        }`,
      };
    }
  }
}
