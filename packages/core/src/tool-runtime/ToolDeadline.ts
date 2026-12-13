import type { CoBunConfig } from "@cobun-oven/config";

/** A request can shorten the configured or declared limit, never extend it. */
export function toolTimeoutMs(
  name: string,
  input: unknown,
  declared?: number,
  config?: CoBunConfig,
): number {
  const command = name === "bash" || name === "run_tests";
  const configured = command ? config?.tools?.bash?.timeoutMs : undefined;
  const requested = command && input && typeof input === "object" && "timeoutMs" in input
    ? input.timeoutMs
    : undefined;
  const bounded = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? Math.max(1000, value) : fallback;
  const policy = bounded(configured, 120000);
  return Math.min(policy, bounded(declared, policy), bounded(requested, policy), 2_147_483_647);
}

type Cancellation = "timeout" | "user";

/** Own the first cancellation cause and remove timer and parent listeners on every exit. */
export function startToolDeadline(timeoutMs: number, parent?: AbortSignal) {
  const controller = new AbortController();
  let cause: Cancellation | undefined;
  let notify!: (event: { kind: Cancellation }) => void;
  const cancellation = new Promise<{ kind: Cancellation }>(resolve => {
    notify = resolve;
  });
  const cancel = (kind: Cancellation) => {
    if (cause) return;
    cause = kind;
    controller.abort(kind);
    notify({ kind });
  };
  const onAbort = () => cancel("user");
  parent?.addEventListener("abort", onAbort, { once: true });
  if (parent?.aborted) onAbort();
  const timer = setTimeout(() => cancel("timeout"), timeoutMs);
  return {
    signal: controller.signal,
    cancellation,
    get cause() {
      return cause;
    },
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onAbort);
    },
  };
}

/** Give a managed command a bounded window to reap its process tree and close its pipes. */
export async function waitForManagedShutdown<T>(execution: Promise<T>, cancelled: T): Promise<T> {
  let deadline: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      execution,
      new Promise<T>(resolve => {
        deadline = setTimeout(() => resolve(cancelled), 5000);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}
