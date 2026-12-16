import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { existsSync } from "fs";
import { join, resolve } from "path";
import {
  foregroundExecutionContract,
  foregroundFailure,
  runForegroundCommand,
} from "./foregroundCommand.js";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import {
  LogTruncator,
  verificationLog,
  redactSecrets,
  readBoundedRegularFile,
} from "@cobun-oven/shared";
import {
  PROCESS_OUTPUT_MAX_BYTES,
  processOutputLimitExceeded,
  readProcessFailureMessage,
  safeProcessFailureMessage,
} from "./processLimits.js";

export const RunTestsInputSchema = z.object({
  command: z.string().trim().min(1).max(100_000).optional(),
});

export type RunTestsInput = z.infer<typeof RunTestsInputSchema>;

export type VerificationCommandKind = "test" | "build" | "lint" | "typecheck" | "syntax";

export type TerminalSuccessKind = "cumcm-finalizer";

const COBUN_TERMINAL_SUCCESS_MARKER = "[COBUN_TERMINAL_SUCCESS]";

// Count only the test runner, with optional project-local test files. Reject
// CLI options that can short-circuit execution or redirect the report.
function isNodeTest(command: string): boolean {
  const [executable, flag, ...files] = command.trim().split(/\s+/);
  return (executable === "node" || executable === "node.exe") && flag === "--test"
    && files.every(file =>
      /^[\w.][\w./-]*\.[cm]?[jt]s$/.test(file) && !file.split("/").includes("..")
      && /(?:^|[./_-])(?:test|spec|tests)(?:[./_-])/.test(file)
    );
}

// Node emits spec or TAP depending on the runtime. An empty discovery or
// skipped-only suite exits successfully but cannot certify a change.
function nodeTestsPassed(output: string): boolean {
  const report = stripVTControlCharacters(output);
  return /^(?:ℹ|#) pass [1-9]\d*\s*$/m.test(report);
}

/**
 * Classify only standalone, conventional verification commands. Arbitrary
 * successful shell commands remain useful output, but cannot satisfy CoBun's
 * completion verification gate.
 */
export function classifyVerificationCommand(
  command: string,
): VerificationCommandKind | undefined {
  if (
    /[\r\n&]/.test(command)
    || /(?:--if-present|--passwithnotests|--allow-no-tests)(?:\s|=|$)/i.test(
      command,
    )
  ) {
    return undefined;
  }
  const normalized = command.trim().replace(/\s+/g, " ");
  if (!normalized || /(?:&&|\|\||[;|<>`]|\$\()/.test(normalized)) {
    return undefined;
  }

  if (isNodeTest(normalized)) return "test";
  const packageScript = normalized.match(
    /^(?:corepack )?(?:pnpm|npm|yarn|bun)(?: run)? (test|build|lint|typecheck|check|verify)(?::[\w.-]+)?(?:\s|$)/i,
  );
  if (packageScript) {
    const script = packageScript[1].toLowerCase();
    if (script === "build") return "build";
    if (script === "lint") return "lint";
    if (script === "typecheck") return "typecheck";
    return script === "test" ? "test" : "typecheck";
  }

  if (/^(?:python(?:\.exe)? -m )?pytest(?:\s|$)/i.test(normalized)) {
    return "test";
  }
  if (
    /^(?:cargo (?:test|check)|go test|dotnet test|mvn(?:w|\.cmd)? (?:test|verify)|\.?[\\/]?gradlew(?:\.bat)? (?:test|check)|make (?:test|check))(?:\s|$)/i
      .test(
        normalized,
      )
  ) {
    return /(?:check|verify)(?:\s|$)/i.test(normalized) ? "typecheck" : "test";
  }
  if (
    /^(?:(?:pnpm|npm|yarn|bun) exec |npx )?(?:tsc|eslint|biome check|ruff check|mypy|pyright|prettier --check)(?:\s|$)/i
      .test(
        normalized,
      )
  ) {
    return /eslint|biome|ruff|prettier/i.test(normalized)
      ? "lint"
      : "typecheck";
  }
  if (
    /^(?:(?:pnpm|npm|yarn|bun) exec |npx )?(?:vitest|jest|mocha|ava)(?:\s|$)/i.test(
      normalized,
    )
  ) {
    return "test";
  }
  if (
    /^(?:python(?:\.exe)? -m (?:compileall|py_compile)|(?:"[^"]*[\\/])?node(?:\.exe)?"? --check)(?:\s|$)/i
      .test(
        normalized,
      )
  ) {
    return "syntax";
  }
  if (
    /^python(?:\.exe)? (?:"[^"]*(?:[\\/](?:code|\.cumcm)[\\/]finalize\.py)"|'[^']*(?:[\\/](?:code|\.cumcm)[\\/]finalize\.py)'|(?:\S*[\\/])?(?:code|\.cumcm)[\\/]finalize\.py)(?:\s|$)/i
      .test(
        normalized,
      )
  ) {
    return "build";
  }
  if (/^(?:cmake --build|dotnet build)(?:\s|$)/i.test(normalized)) {
    return "build";
  }
  return undefined;
}

/**
 * Recognize a terminal completion contract only for the project-local CUMCM
 * finalizer. Arbitrary commands cannot acquire completion semantics merely by
 * printing the marker.
 */
export function detectTrustedTerminalSuccess(
  command: string,
  cwd: string,
  output: string,
  exitCode: number | null,
): TerminalSuccessKind | undefined {
  if (
    exitCode !== 0
    || classifyVerificationCommand(command) !== "build"
    || !output.includes(COBUN_TERMINAL_SUCCESS_MARKER)
  ) {
    return undefined;
  }
  const normalized = command.trim().replace(/\s+/g, " ");
  const match = /^python(?:\.exe)?\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?=\s|$)/i.exec(
    normalized,
  );
  const script = match?.[1] || match?.[2] || match?.[3];
  if (!script) return undefined;
  const actual = comparablePath(resolve(cwd, script));
  const expected = [
    resolve(cwd, ".cumcm", "finalize.py"),
    // Read compatibility for projects scaffolded by CoBun <= 0.8.3.
    resolve(cwd, "code", "finalize.py"),
  ].map(comparablePath);
  return expected.includes(actual) ? "cumcm-finalizer" : undefined;
}

function comparablePath(value: string): string {
  const normalized = value.replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export class RunTestsTool implements
  CoBunTool<
    RunTestsInput,
    { stdout: string; stderr: string; exitCode: number | null }
  >
{
  name = "run_tests";
  description =
    "Run one standalone project verification command in the native OS shell. Recognized test, build, lint, typecheck, or syntax commands (including python -m py_compile) count toward the completion gate; arbitrary or piped shell commands do not. If omitted, CoBun auto-detects the project test runner.";
  inputSchema = RunTestsInputSchema;
  risk = "execute" as const;
  execution = foregroundExecutionContract;

  async execute(
    input: RunTestsInput,
    ctx: ToolContext,
  ): Promise<ToolResult<{ stdout: string; stderr: string; exitCode: number | null }>> {
    let testCommand = input.command;

    if (!testCommand) {
      testCommand = this.inferTestCommand(ctx.cwd);
    }
    const verificationKind = classifyVerificationCommand(testCommand);
    const configuredTimeout = ctx.config?.tools?.bash?.timeoutMs;
    const timeout = typeof configuredTimeout === "number"
        && Number.isFinite(configuredTimeout)
      ? Math.max(1000, configuredTimeout)
      : 120000;

    try {
      const { result, sandboxed } = await runForegroundCommand(testCommand, ctx, timeout);

      const stdout = result.stdout || "";
      const stderr = result.stderr || "";
      const failureMessage = readProcessFailureMessage(result, {
        sandboxBackend: sandboxed.backend,
      });
      const outputLimitExceeded = result.failed && processOutputLimitExceeded(result);
      const exitCode = result.exitCode ?? null;
      const terminalSuccess = result.failed ? undefined : detectTrustedTerminalSuccess(
        testCommand,
        ctx.cwd,
        `${stdout}\n${stderr}`,
        exitCode,
      );

      const displayStdout = result.failed ? verificationLog(stdout, 20_000) : redactSecrets(
        LogTruncator.truncate(stdout, 150, 20000),
      );
      const displayStderr = result.failed ? verificationLog(stderr, 20_000) : redactSecrets(
        LogTruncator.truncate(stderr, 150, 20000),
      );
      const truncated = outputLimitExceeded
        || displayStdout.length !== stdout.length
        || displayStderr.length !== stderr.length;

      return {
        ok: !result.failed && exitCode === 0,
        data: { stdout: displayStdout, stderr: displayStderr, exitCode },
        display: `Ran tests using command "${
          safeProcessFailureMessage(testCommand)
        }":\n\nStdout:\n${displayStdout}\n\nStderr:\n${displayStderr}\n\nExit code: ${
          exitCode ?? "unavailable"
        }`,
        error: result.isCanceled
          ? "Test execution was interrupted by the user."
          : result.timedOut
          ? `Test execution timed out after ${timeout}ms.`
          : outputLimitExceeded
          ? `Test output exceeded the ${
            PROCESS_OUTPUT_MAX_BYTES / (1024 * 1024)
          } MiB capture limit.`
          : result.exitCode !== undefined && result.exitCode !== 0
          ? `Tests failed with exit code ${result.exitCode}`
          : result.failed
          ? `Test execution failed: ${failureMessage}`
          : undefined,
        failure: foregroundFailure(result, timeout),
        metadata: {
          truncated,
          stdoutChars: stdout.length,
          stderrChars: stderr.length,
          outputLimitExceeded,
          verificationEvidence: verificationKind !== undefined
            && (!isNodeTest(testCommand) || nodeTestsPassed(stdout)),
          ...(verificationKind ? { verificationKind } : {}),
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
          ...(terminalSuccess ? { terminalSuccess } : {}),
        },
      };
    } catch (error: unknown) {
      if (
        (error instanceof Error && error.name === "AbortError")
        || ctx.abortSignal?.aborted
      ) {
        return {
          ok: false,
          error: `Test execution was interrupted by the user.`,
        };
      }
      return {
        ok: false,
        error: `Failed to run tests: ${
          safeProcessFailureMessage(error instanceof Error ? error.message : String(error))
        }`,
      };
    }
  }

  /** Resolve the conventional command before requesting approval for automatic verification. */
  public inferTestCommand(cwd: string): string {
    if (existsSync(join(cwd, "Cargo.toml"))) {
      return "cargo test";
    }
    if (existsSync(join(cwd, "go.mod"))) {
      return "go test ./...";
    }
    if (existsSync(join(cwd, "pom.xml"))) {
      return "mvn test";
    }
    if (existsSync(join(cwd, "build.gradle"))) {
      return "./gradlew test";
    }
    if (existsSync(join(cwd, "package.json"))) {
      try {
        const raw = readBoundedRegularFile(
          join(cwd, "package.json"),
          1024 * 1024,
        );
        if (raw === undefined) return "npm test";
        const pkg = JSON.parse(raw);
        if (pkg.scripts?.test) {
          if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm test";
          if (existsSync(join(cwd, "yarn.lock"))) return "yarn test";
          return "npm test";
        }
      } catch {
        // Fallback
      }
      return "npm test";
    }
    if (
      existsSync(join(cwd, "pytest.ini"))
      || existsSync(join(cwd, "pyproject.toml"))
    ) {
      return "pytest";
    }
    return "npm test";
  }
}
