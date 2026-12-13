import { it } from "node:test";
import { deepEqual } from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { AgentBatch } from "./AgentBatch.js";
it("retains isolated workspaces until the last cancelled tool finishes", async () => {
  const batches = new AgentBatch();
  const events: string[] = [];
  let release!: () => void;
  batches.retainUntil(new Promise<void>(resolve => {
    release = resolve;
  }));
  batches.afterDrain(() => events.push("discard"));
  await setImmediate();
  deepEqual(events.length, 0);
  events.push("tool exit");
  release();
  await setImmediate();
  deepEqual(events, ["tool exit", "discard"]);
});
it("preserves an isolated workspace when shutdown cannot be confirmed", async () => {
  const batches = new AgentBatch();
  const events: string[] = [];
  batches.retainUntil(Promise.reject(Error("lost")));
  batches.afterDrain(() => events.push("discard"));
  await setImmediate();
  deepEqual(events.length, 0);
});
