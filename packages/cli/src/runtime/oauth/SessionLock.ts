import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ensurePrivateDirectory, tryAcquireLocalWriterLock } from "@cobun-oven/shared";

/** Serialize OAuth writes across desktop windows, CLI sessions and sign-out. */
export async function withSessionLock<T>(
  directory: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
) {
  ensurePrivateDirectory(directory);
  const path = join(directory, "session.lock");
  for (let attempt = 0; attempt < 200; attempt++) {
    signal?.throwIfAborted();
    const release = tryAcquireLocalWriterLock(path);
    if (release) {
      try {
        return await run();
      } finally {
        release();
      }
    }
    await delay(100, undefined, { signal });
  }
  throw Error("OAuth session is busy.");
}
