import { runCleanupSteps } from "@cobun-oven/shared";

export interface RuntimeScope {
  readonly signal: AbortSignal;
  /** Register immediately after acquisition. The most recently acquired resource closes first. */
  defer(release: () => unknown): void;
}

/** Cancel background work before unwinding even a partially initialized host. */
export async function withRuntimeScope<T>(run: (scope: RuntimeScope) => Promise<T>): Promise<T> {
  const lifetime = new AbortController();
  const releases: Array<() => unknown> = [];
  const scope: RuntimeScope = {
    signal: lifetime.signal,
    defer(release) {
      lifetime.signal.throwIfAborted();
      releases.push(release);
    },
  };
  let outcome: { value: T } | { error: unknown };
  try {
    outcome = { value: await run(scope) };
  } catch (error) {
    outcome = { error };
  }
  lifetime.abort();
  try {
    await runCleanupSteps(...releases.reverse());
  } catch (cleanupError) {
    if ("value" in outcome) throw cleanupError;
    throw new AggregateError([outcome.error, cleanupError], "Runtime and cleanup both failed.", {
      cause: outcome.error,
    });
  }
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}

/** Share process and desktop-host shutdown signals without retaining listeners across handoffs. */
export function hostShutdown(
  scope: RuntimeScope,
  hostPid = Number(process.env.COBUN_DESKTOP_HOST_PID),
): Promise<void> {
  return new Promise<void>(resolve => {
    const stop = () => resolve();
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, stop);
      scope.defer(() => process.off(signal, stop));
    }
    if (!Number.isSafeInteger(hostPid) || hostPid <= 1 || hostPid === process.pid) return;
    const watcher = setInterval(() => {
      try {
        process.kill(hostPid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ESRCH") stop();
      }
    }, 3000);
    watcher.unref();
    scope.defer(() => clearInterval(watcher));
  });
}
