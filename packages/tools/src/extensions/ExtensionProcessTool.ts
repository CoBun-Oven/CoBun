import { existsSync, lstatSync, realpathSync } from "fs";
import { basename, dirname, join, resolve } from "path";
import { z } from "zod";
import {
  buildSanitizedChildEnvironment,
  spawnTaskProcess,
  redactSecrets,
  resolveSafePath,
} from "@cobun-oven/shared";
import {
  assertExtensionIntegrity,
  createExtensionToolInputSchema,
  type InstalledExtensionToolContribution,
} from "@cobun-oven/config";
import { sandboxInvocation, type ProcessSandboxNetwork } from "@cobun-oven/sandbox";
import { signalProcessTree } from "../runtime/ProcessTree.js";
import type { CoBunTool, ToolContext, ToolResult, ToolExecutionContract } from "../types.js";

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const TERMINATION_GRACE_MS = 750;
const HARD_TERMINATION_LIMIT_MS = 5_000;

const ExtensionToolResultSchema = z
  .object({
    protocol: z.literal("cobun-extension-tool-result-v1"),
    ok: z.boolean(),
    data: z.unknown().optional(),
    display: z
      .string()
      .max(1024 * 1024)
      .optional(),
    error: z.string().max(20_000).optional(),
  })
  .strict();

/** Run one trusted extension entrypoint through CoBun's required process sandbox. */
export class ExtensionProcessTool implements
  CoBunTool<
    Record<string, unknown>,
    unknown
  >
{
  public readonly name: string;
  public readonly description: string;
  public readonly inputSchema: z.ZodType<Record<string, unknown>>;
  public readonly inputJsonSchema: Record<string, unknown>;
  public readonly risk: InstalledExtensionToolContribution["risk"];
  public readonly execution: ToolExecutionContract;

  public constructor(
    private readonly contribution: InstalledExtensionToolContribution,
  ) {
    this.contribution = structuredClone(contribution);
    this.name = contribution.runtimeName;
    this.description =
      `[Extension Tool: ${contribution.extensionId}/${contribution.contributionName}] `
      + contribution.definition.description;
    this.risk = contribution.risk;
    this.execution = {
      version: 2,
      readOnly: false,
      idempotent: false,
      concurrency: "exclusive",
      cancellation: "cooperative",
      timeoutMs: Math.max(
        1000,
        contribution.definition.timeoutMs + HARD_TERMINATION_LIMIT_MS,
      ),
    };
    this.inputSchema = createExtensionToolInputSchema(
      this.contribution.definition.inputSchema,
    );
    this.inputJsonSchema = structuredClone(
      contribution.definition.inputSchema,
    ) as unknown as Record<string, unknown>;
  }

  public async execute(
    input: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult<unknown>> {
    if (context.abortSignal?.aborted)
      return {
        ok: false,
        error: "Extension tool execution was cancelled before starting.",
      };
    const parsedInput = this.inputSchema.safeParse(input);
    if (!parsedInput.success)
      return {
        ok: false,
        error: "Extension tool input does not match its declared schema.",
      };
    if (Number(process.versions.node.split(".")[0]) < 24)
      return {
        ok: false,
        error: "Extension process isolation requires Node.js 24 or newer.",
      };
    try {
      const policy = context.config?.managedPolicy;
      if (
        policy?.disableExtensionTools
        || (policy?.allowedExtensions
          && !policy.allowedExtensions.includes(this.contribution.extensionId))
      )
        throw Error("Extension tool disabled by managed policy.");
      if (this.contribution.integrity)
        assertExtensionIntegrity(this.contribution.extensionRoot, this.contribution.integrity);
      const entrypoint = resolveSafePath(
        this.contribution.extensionRoot,
        this.contribution.definition.entrypoint,
      );
      if (
        !existsSync(entrypoint)
        || lstatSync(entrypoint).isSymbolicLink()
        || !lstatSync(entrypoint).isFile()
      ) {
        return {
          ok: false,
          error: "Extension tool entrypoint is missing or unsafe.",
        };
      }

      // Node checks the spelling passed to fs against its permission roots.
      const workspaceRoot = realpathSync(context.cwd);
      const extensionRoot = realpathSync(this.contribution.extensionRoot);
      const inputText = JSON.stringify({
        protocol: "cobun-extension-tool-input-v1",
        tool: {
          id: this.contribution.extensionId,
          name: this.contribution.contributionName,
        },
        input: parsedInput.data,
        context: {
          cwd: workspaceRoot,
          sessionId: context.sessionId,
        },
      });
      if (Buffer.byteLength(inputText, "utf8") > MAX_INPUT_BYTES) {
        return {
          ok: false,
          error: `Extension tool input exceeds the ${MAX_INPUT_BYTES} byte limit.`,
        };
      }

      const roots = this.resolveRoots(context.cwd);
      const environment = buildSanitizedChildEnvironment({
        mode: "minimal",
        extra: {
          COBUN_EXTENSION_ID: this.contribution.extensionId,
          COBUN_EXTENSION_ROOT: extensionRoot,
          COBUN_WORKSPACE_ROOT: workspaceRoot,
        },
      });
      const invocation = sandboxInvocation(
        {
          file: process.execPath,
          args: [
            "--permission",
            ...uniqueRoots([...roots.readOnly, ...roots.writable]).map(
              (root) => `--allow-fs-read=${root}`,
            ),
            ...roots.writable.map((root) => `--allow-fs-write=${root}`),
            "--",
            realpathSync(entrypoint),
            ...this.contribution.definition.args,
          ],
        },
        {
          cwd: extensionRoot,
          mode: "required",
          network: "deny" satisfies ProcessSandboxNetwork,
          environment,
          trustRoots: context.config?.security.windowsSandboxTrustRoots,
          boundaryRoots: [extensionRoot, workspaceRoot],
          readOnlyRoots: roots.readOnly,
          writableRoots: roots.writable,
        },
      );

      return this.runProcess(
        invocation.file,
        invocation.args,
        inputText,
        environment,
        this.contribution.definition.timeoutMs,
        this.contribution.definition.maxOutputBytes,
        context.abortSignal,
        this.contribution.extensionId,
      );
    } catch (error) {
      const message = safeMessage(error);
      return {
        ok: false,
        error: message,
        failure: {
          code: "unavailable",
          retryable: false,
          message,
          details: { executionStarted: false, executionSettled: true },
        },
      };
    }
  }

  private resolveRoots(cwd: string): {
    readOnly: string[];
    writable: string[];
  } {
    const readOnly = [this.contribution.extensionRoot];
    const writable: string[] = [];
    for (const permission of this.contribution.filesystem) {
      const root = permission.scope === "*"
        ? resolveSafePath(cwd, ".")
        : resolveSafePath(cwd, permission.scope);
      if (permission.mode === "write" && this.risk !== "read") {
        if (
          pathsOverlap(canonicalPermissionRoot(root), realpathSync(this.contribution.extensionRoot))
        )
          throw Error("Extension code cannot be a writable workspace root.");
        writable.push(root);
      } else readOnly.push(root);
    }
    return {
      writable: uniqueRoots(writable),
      readOnly: uniqueRoots(
        readOnly.filter(
          (readRoot) => !writable.some((writeRoot) => pathsOverlap(readRoot, writeRoot)),
        ),
      ),
    };
  }

  private runProcess(
    file: string,
    args: string[],
    input: string,
    environment: NodeJS.ProcessEnv,
    timeoutMs: number,
    maxOutputBytes: number,
    abortSignal: AbortSignal | undefined,
    extensionId: string,
  ): Promise<ToolResult<unknown>> {
    return new Promise((resolveResult) => {
      let child: ReturnType<typeof spawnTaskProcess>;
      try {
        child = spawnTaskProcess(file, args, {
          terminateGraceMs: TERMINATION_GRACE_MS,
          cwd: this.contribution.extensionRoot,
          env: environment,
        });
      } catch (error: unknown) {
        resolveResult({
          ok: false,
          error: `Extension tool ${extensionId} could not start: ${safeMessage(error)}`,
        });
        return;
      }

      let settled = false;
      let terminationStarted = false;
      let stopReason: string | undefined;
      let output = Buffer.alloc(0);
      let stderr = Buffer.alloc(0);
      let hardLimit: NodeJS.Timeout | undefined;
      let removeAbortListener: (() => void) | undefined;

      const finish = (result: ToolResult<unknown>): void => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        if (hardLimit) clearTimeout(hardLimit);
        removeAbortListener?.();
        child.stdout?.removeAllListeners();
        child.stderr?.removeAllListeners();
        child.removeAllListeners("error");
        child.removeAllListeners("close");
        resolveResult(result);
      };

      const terminate = (reason: string): void => {
        if (terminationStarted || settled) return;
        terminationStarted = true;
        stopReason = reason;
        void (async () => {
          await signalProcessTree(child, false);
          await new Promise((resolve) => setTimeout(resolve, TERMINATION_GRACE_MS));
          if (!settled) await signalProcessTree(child, true);
        })().catch(() => undefined);
        hardLimit = setTimeout(() => {
          // A termination deadline is not evidence of process exit. The outer
          // StepRunner can stop waiting while retaining its exclusive lease.
          if (!settled)
            void signalProcessTree(child, true).catch(() => undefined);
        }, HARD_TERMINATION_LIMIT_MS);
        hardLimit.unref?.();
      };

      child.stdout?.on("data", (chunk: Buffer | string) => {
        const next = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk, "utf8");
        if (output.length + next.length > maxOutputBytes) {
          terminate(
            `Extension tool output exceeded the ${maxOutputBytes} byte limit.`,
          );
          return;
        }
        output = Buffer.concat([output, next]);
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        const next = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk, "utf8");
        stderr = Buffer.concat([stderr, next]).subarray(-MAX_STDERR_BYTES);
      });
      child.on("error", (error) => {
        if (child.pid) {
          terminate(`Extension tool process error: ${safeMessage(error)}`);
          return;
        }
        finish({
          ok: false,
          error: `Extension tool ${extensionId} failed to start or communicate: ${
            safeMessage(error)
          }`,
        });
      });
      child.once("close", (code, signal) => {
        if (settled) return;
        if (stopReason) {
          finish({ ok: false, error: stopReason });
          return;
        }
        if (code !== 0) {
          const detail = sanitize(stderr.toString("utf8"));
          finish({
            ok: false,
            error: `Extension tool exited with code ${code ?? "unknown"}${
              signal ? ` (${signal})` : ""
            }.${detail ? ` ${detail}` : ""}`,
          });
          return;
        }
        const parsed = parseResult(output.toString("utf8"));
        finish(parsed);
      });

      const timeout = setTimeout(
        () => terminate(`Extension tool timed out after ${timeoutMs}ms.`),
        timeoutMs,
      );
      timeout.unref?.();
      if (abortSignal) {
        const onAbort = () => terminate("Extension tool execution was cancelled by the user.");
        abortSignal.addEventListener("abort", onAbort, { once: true });
        removeAbortListener = () => abortSignal.removeEventListener("abort", onAbort);
        if (abortSignal.aborted) onAbort();
      }
      child.stdin?.once("error", (error) => {
        if (!settled)
          terminate(`Extension tool input failed: ${safeMessage(error)}`);
      });
      child.stdin?.end(input, "utf8");
    });
  }
}

function parseResult(raw: string): ToolResult<unknown> {
  let value: unknown;
  try {
    value = JSON.parse(raw.trim());
  } catch {
    return { ok: false, error: "Extension tool returned invalid JSON." };
  }
  const parsed = ExtensionToolResultSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Extension tool returned an invalid result contract.",
    };
  }
  if (!parsed.data.ok) {
    return {
      ok: false,
      error: sanitize(
        parsed.data.error
          || parsed.data.display
          || "Extension tool reported failure.",
      ),
    };
  }
  const data = redactJson(parsed.data.data);
  const display = parsed.data.display
    ? sanitize(parsed.data.display)
    : data === undefined
    ? undefined
    : sanitize(JSON.stringify(data));
  return { ok: true, data, ...(display ? { display } : {}) };
}

function redactJson(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(redactSecrets(JSON.stringify(value)));
  } catch {
    return undefined;
  }
}

function sanitize(value: string): string {
  return redactSecrets(value)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 20_000);
}

function safeMessage(error: unknown): string {
  return sanitize(error instanceof Error ? error.message : String(error));
}

function uniqueRoots(roots: string[]): string[] {
  return [...new Set(roots.map(canonicalPermissionRoot))];
}

function canonicalPermissionRoot(root: string): string {
  let existing = resolve(root);
  const suffix: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing)
      throw new Error("Extension permission root is unavailable.");
    suffix.unshift(basename(existing));
    existing = parent;
  }
  return join(realpathSync(existing), ...suffix);
}

function pathsOverlap(left: string, right: string): boolean {
  const a = resolve(left)
    .replaceAll("\\", "/")
    .replace(/\/+$/, "")
    .toLowerCase();
  const b = resolve(right)
    .replaceAll("\\", "/")
    .replace(/\/+$/, "")
    .toLowerCase();
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
