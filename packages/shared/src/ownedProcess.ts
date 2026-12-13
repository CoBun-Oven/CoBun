import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { observeCommand, type CommandOutcome } from "./commandLifecycle.mjs";
import type { WorkspaceCommandAdmission } from "./workspaceCommandFence.js";
import { fileURLToPath } from "node:url";
import { buildSanitizedChildEnvironment, HIDDEN_CHILD_PROCESS_OPTIONS } from "./childProcess.js";

interface TaskProcessOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  terminateGraceMs?: number;
  workspaceFence?: WorkspaceCommandAdmission;
  /** Set only when launching the CoBun CLI worker for a daemon attempt. */
  executionTicket?: { file: string; generation: string };
}

/** Start a managed process group whose host observes owner exit over IPC. */
export function spawnTaskProcess(
  file: string,
  args: readonly string[],
  options: TaskProcessOptions,
): ChildProcessWithoutNullStreams {
  return spawnSupervisedProcess(file, args, options, false);
}

function spawnSupervisedProcess(
  file: string,
  args: readonly string[],
  options: TaskProcessOptions,
  reportWorkerExit: boolean,
  guardFile?: string,
): ChildProcessWithoutNullStreams {
  const inheritedTicket = process.env.COBUN_CHILD_PROCESS === "1"
    ? process.env.COBUN_MANAGED_EXECUTION
    : undefined;
  const ticket = options.executionTicket
    ? JSON.stringify(options.executionTicket)
    : inheritedTicket;
  // A guardian must outlive its owner on Windows to retire the worker tree
  // and commit the guard receipt after an unexpected IPC disconnect.
  const detached = process.platform !== "win32" || guardFile !== undefined;
  const host = spawn(process.execPath, [
    fileURLToPath(
      new URL(guardFile ? "./commandGuardian.mjs" : "./processHost.mjs", import.meta.url),
    ),
    file,
    ...args,
  ], {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    cwd: options.cwd,
    env: buildSanitizedChildEnvironment({ mode: "minimal" }),
    detached,
    stdio: ["pipe", "pipe", "pipe", "ipc"],
  });
  // Only the intended worker receives its supplied environment. The host loads only Node built-ins.
  host.send(
    {
      env: options.env,
      graceMs: options.terminateGraceMs,
      reportWorkerExit,
      guardFile,
      ticket,
      propagateTicket: Boolean(options.executionTicket),
    },
    error => {
      if (error && host.connected) host.disconnect();
    },
  );
  // Node types lose the three pipe types when the fourth stdio descriptor is IPC.
  return host as ChildProcessWithoutNullStreams;
}

/** Run a streamed command whose process group is retired before terminal status is published. */
export function spawnOwnedCommand(
  file: string,
  args: readonly string[],
  options: TaskProcessOptions,
) {
  if (!options.workspaceFence)
    return observeCommand(spawnSupervisedProcess(file, args, options, true));
  const reservation = options.workspaceFence.reserve();
  try {
    const child = spawnSupervisedProcess(file, args, options, true, reservation.file);
    let outcome: CommandOutcome = {
      exitCode: null,
      signal: null,
      outcomeUnknown: true,
      error: Error("The command guardian exited without a confirmed result."),
    };
    child.on("message", message => {
      if (
        typeof message !== "object" || !message || !("type" in message)
        || message.type !== "retired"
      ) return;
      if (
        !("code" in message)
        || !(message.code === null
          || (typeof message.code === "number" && Number.isSafeInteger(message.code)))
      ) return;
      outcome = {
        exitCode: message.code,
        outcomeUnknown: "outcomeUnknown" in message && message.outcomeUnknown === true,
        signal: "signal" in message && typeof message.signal === "string" ? message.signal : null,
        ...("error" in message && typeof message.error === "string"
          ? { error: Error(message.error) }
          : {}),
      };
    });
    child.on("error", error => {
      outcome.error = error;
      if (!child.pid) outcome.outcomeUnknown = false;
    });
    const closed = new Promise<CommandOutcome>(resolve =>
      child.once("close", () => resolve(outcome))
    )
      .finally(reservation.release);
    return {
      child,
      stop() {
        if (child.connected) child.send("stop", () => {});
      },
      closed,
    };
  } catch (error) {
    reservation.release();
    throw error;
  }
}

/** Run an owned foreground command with bounded output and wait for process-tree termination. */
export async function runForegroundProcess(
  file: string,
  args: readonly string[],
  options: TaskProcessOptions & {
    signal?: AbortSignal;
    timeoutMs: number;
    maxOutputBytes: number;
  },
) {
  options.signal?.throwIfAborted();
  if (
    !Number.isSafeInteger(options.maxOutputBytes) || options.maxOutputBytes <= 0
    || !Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0
  ) throw Error("Invalid foreground process limits.");
  const command = spawnOwnedCommand(file, args, options);
  const child = command.child;
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let reason: "abort" | "timeout" | "output" | undefined;
  function stop(cause: NonNullable<typeof reason>) {
    if (reason) return;
    reason = cause;
    command.stop();
  }
  function capture(chunk: Buffer, chunks: Buffer[], bytes: number) {
    const remaining = options.maxOutputBytes - bytes;
    if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
    if (chunk.length > remaining) stop("output");
    return Math.min(options.maxOutputBytes, bytes + chunk.length);
  }
  child.stdout.on("data", (chunk: Buffer) => {
    stdoutBytes = capture(chunk, stdout, stdoutBytes);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderrBytes = capture(chunk, stderr, stderrBytes);
  });
  child.stdin.on("error", () => {});
  child.stdin.end();
  const abort = () => stop("abort");
  const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  const outcome = await command.closed.finally(() => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  });
  const exitCode = outcome.exitCode ?? undefined;
  return {
    stdout: Buffer.concat(stdout, stdoutBytes).toString("utf8").replace(/\r?\n$/, ""),
    stderr: Buffer.concat(stderr, stderrBytes).toString("utf8").replace(/\r?\n$/, ""),
    exitCode,
    failed: Boolean(outcome.error || reason || exitCode !== 0),
    outcomeUnknown: outcome.outcomeUnknown === true,
    timedOut: reason === "timeout",
    isCanceled: reason === "abort",
    isMaxBuffer: reason === "output",
    shortMessage: outcome.error?.message ?? (outcome.signal
      ? "Command terminated by " + outcome.signal
      : "Command supervisor exited before reporting success."),
  };
}
