import { getEventListeners } from "node:events";
import { it, expect } from "../../../../scripts/testing/support.mjs";
import { startSharedIndexTask } from "./SharedIndexTask.js";

it("delivers shared failures to remaining waiters and removes cancellation listeners", async () => {
  let fail!: (error: Error) => void;
  const task = startSharedIndexTask(() =>
    new Promise<string>((_, reject) => {
      fail = reject;
    })
  );
  const first = new AbortController();
  const second = new AbortController();
  const cancelled = task.wait(first.signal, () => "cancelled");
  const active = task.wait(second.signal, () => "cancelled");
  first.abort();
  expect(await cancelled).toBe("cancelled");
  expect(task.signal.aborted).toBe(false);
  fail(new Error("snapshot read failed"));
  await expect(active).rejects.toThrow("snapshot read failed");
  expect(getEventListeners(first.signal, "abort")).toHaveLength(0);
  expect(getEventListeners(second.signal, "abort")).toHaveLength(0);
});
