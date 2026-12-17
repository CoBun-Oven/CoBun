import { test } from "node:test";
import assert from "node:assert/strict";
import { timeline, versions } from "./build.mjs";

test("rejects unsafe version paths and non-numeric run identifiers", () => {
  for (const version of ["../3.5.7", "3.5.7/", "dev", "3.5.7-beta"])
    assert.throws(() => versions([], { version, run: "42" }));
  assert.throws(() => versions([], { version: "3.5.7", run: "../1" }));
});
test("keeps numeric version order, replaces duplicate entries and bounds size", () => {
  const history = Array.from({ length: 6 }, (_, i) => ({ version: "3.5." + i, run: "1" }));
  const next = versions(history, { version: "3.5.10", run: "2" });
  assert.equal(next.length, 6);
  assert.equal(next[0].version, "3.5.10");
  const retry = versions(next, { version: "3.5.10", run: "3" });
  assert.equal(retry[0].run, "3");
  assert.equal(retry[1].version, "3.5.5");
});
test("keeps irregular capture intervals and rejects missing or reversed frames", () => {
  assert.match(timeline([0, 100, 373, 500]), /duration 0\.273/);
  for (const times of [[], [0, 100, 40, 210], [0, 100, 100, 500]])
    assert.throws(() => timeline(times));
});
