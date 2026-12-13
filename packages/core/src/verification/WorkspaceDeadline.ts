/** Bind the timer to the scan lifetime so completed scans release their async context immediately. */
export function workspaceDeadline(parent?: AbortSignal, timeoutMs = 120_000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647)
    throw new RangeError("Invalid workspace scan timeout.");
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const timer = setTimeout(
    () => controller.abort(new DOMException("Workspace scan timed out.", "TimeoutError")),
    timeoutMs,
  );
  timer.unref();
  return { signal, dispose: () => clearTimeout(timer) };
}
