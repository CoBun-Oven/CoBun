import { it } from "node:test";
import { equal } from "node:assert/strict";
import { DaemonQueueScheduler } from "./DaemonQueueScheduler.js";

it("starts a fresh pass after stopping during failed dispatch backoff", async () => {
  let attempts = 0;
  const scheduler = new DaemonQueueScheduler(() => "v", () => {
    if (++attempts === 1) throw Error("busy");
    return false;
  });
  try {
    scheduler.start();
    await Promise.resolve();
    scheduler.stop();
    scheduler.start();
    await Promise.resolve();
    equal(attempts, 2);
  } finally {
    scheduler.stop();
  }
});
it("ignores stale callbacks when a dispatch restarts its own scheduler", async () => {
  let attempts = 0;
  const scheduler = new DaemonQueueScheduler(() => "v", () => {
    if (++attempts === 1) {
      scheduler.wake();
      scheduler.stop();
      scheduler.start();
      throw Error("prior lifetime");
    }
    return false;
  });
  try {
    scheduler.start();
    scheduler.wake();
    scheduler.wake();
    await Promise.resolve();
    await Promise.resolve();
    equal(attempts, 2);
  } finally {
    scheduler.stop();
  }
});
