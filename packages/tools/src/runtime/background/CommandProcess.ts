import type { spawnOwnedCommand } from "@cobun-oven/shared";
import { BackgroundTaskTerminationError, type BackgroundTaskStatus } from "./Contracts.js";
import type { TaskOutput } from "./TaskOutput.js";

type ExitStatus = Exclude<BackgroundTaskStatus, "running">;
type Reason = "killed" | "timed_out";
type OwnedCommand = ReturnType<typeof spawnOwnedCommand>;

/** One process group, one stop reason and one terminal result, even for concurrent callers. */
export class CommandProcess {
  private requested?: Reason;
  private stopping?: Promise<void>;
  private timeout?: NodeJS.Timeout;
  private constructor(
    private readonly id: string,
    private readonly command: OwnedCommand,
    private readonly graceMs: number,
  ) {}
  static observe(
    id: string,
    command: OwnedCommand,
    graceMs: number,
    timeoutMs: number | undefined,
    output: TaskOutput,
    onExit: (status: ExitStatus, code: number | null, signal?: string) => void,
  ): CommandProcess {
    const process = new CommandProcess(id, command, graceMs);
    command.child.stdout.on("data", (data: Buffer) => output.append("stdout", data));
    command.child.stderr.on("data", (data: Buffer) => output.append("stderr", data));
    const timeout = normalizeOptionalTimeout(timeoutMs);
    if (timeout !== undefined) {
      process.timeout = setTimeout(() => {
        void process.stop("timed_out").catch(() =>
          output.append("stderr", "\nCoBun could not confirm timeout termination.\n")
        );
      }, timeout);
      process.timeout.unref();
    }
    void command.closed.then(({ error, outcomeUnknown, exitCode, signal }) => {
      clearTimeout(process.timeout);
      if (error) output.append("stderr", error.message + "\n");
      const status = outcomeUnknown
        ? "outcome_unknown"
        : error
        ? "failed"
        : process.requested ?? (exitCode === 0 ? "completed" : "failed");
      onExit(status, exitCode, signal ?? undefined);
    }, () => {
      clearTimeout(process.timeout);
      output.append("stderr", "Command supervision failed before confirming termination.\n");
      onExit("outcome_unknown", null);
    });
    return process;
  }
  stop(reason: Reason): Promise<void> {
    if (this.stopping) return this.stopping;
    this.requested ??= reason;
    clearTimeout(this.timeout);
    this.stopping = this.requestStop().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }
  private async requestStop(): Promise<void> {
    this.command.stop();
    const stopped = await waitWithTimeout(
      this.command.closed.then(outcome => {
        if (outcome.outcomeUnknown)
          throw new BackgroundTaskTerminationError("Command outcome unknown.");
      }),
      this.graceMs + 5000,
    ).catch(() => false);
    if (!stopped)
      throw new BackgroundTaskTerminationError(
        "Background task " + this.id + " has not confirmed termination.",
      );
  }
}

async function waitWithTimeout(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function normalizeOptionalTimeout(
  value: number | undefined,
): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.max(1_000, Math.min(24 * 60 * 60 * 1_000, Math.floor(value)));
}
