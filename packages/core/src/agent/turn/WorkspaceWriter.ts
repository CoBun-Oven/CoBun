import { setTimeout as delay } from "node:timers/promises";
import { localWriterPath, tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { eventBus } from "../../events/EventBus.js";

/** Interactive recovery must fail promptly when another session owns the checkout. */
export function tryWorkspaceWriter(cwd: string) {
  return tryAcquireLocalWriterLock(localWriterPath("workspace-writers", cwd));
}

/** Hold a crash-released writer lease from checkpoint capture through final review.
 * Different sessions can still generate and perform read-only work concurrently.
 */
export async function acquireWorkspaceWriter(cwd: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const file = localWriterPath("workspace-writers", cwd);
  let wait = 20;
  for (;;) {
    signal.throwIfAborted();
    const release = tryAcquireLocalWriterLock(file);
    if (release) return release;
    if (wait === 20)
      eventBus.emitEvent("info", { message: "Waiting for another workspace edit to finish." });
    await delay(wait, undefined, { signal });
    wait = Math.min(wait * 2, 250);
  }
}
