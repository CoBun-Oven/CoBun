import { test } from "node:test";
import assert from "node:assert/strict";
import { createSoakHealth } from "./soak-health.mjs";

test("soak samples distinguish transient shutdown from persistent child handles and keep the first failure", () => {
  const monitor = createSoakHealth();
  const record = (childHandles, passed = true) => monitor.record({
    heapBytes: 10,
    rssBytes: 50,
    openDescriptors: null,
    childHandles,
    retained: { AgentLoop: 0 },
    taskStorageBytes: { example: childHandles + 10 },
    passed,
  });
  assert.equal(record(1), undefined);
  assert.equal(record(0), undefined);
  assert.equal(record(2), undefined);
  assert.deepEqual(record(1), { round: 4, reason: "unsettled_children", retained: [] });
  record(0, false);
  const { firstFailure, metrics } = monitor.summary();
  assert.equal(firstFailure.round, 4);
  assert.equal(metrics.openDescriptors, undefined);
  assert.deepEqual(metrics["storage:example"], { first: 11, min: 10, max: 12, last: 10 });
});
