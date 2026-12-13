import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { workspaceDeadline } from "./WorkspaceDeadline.js";

test("completed scans disarm their deadline before leaving the run scope", async () => {
  const done = workspaceDeadline(undefined, 1);
  done.dispose();
  done.dispose();
  const active = workspaceDeadline(undefined, 1);
  try {
    await wait(15);
    assert.equal(done.signal.aborted, false);
    assert.equal(active.signal.reason.name, "TimeoutError");
  } finally {
    active.dispose();
  }
});

test("scan cancellation propagates an existing or future parent reason", () => {
  const parent = new AbortController();
  const pending = workspaceDeadline(parent.signal);
  parent.abort(new Error("stopped"));
  const late = workspaceDeadline(parent.signal);
  try {
    assert.equal(pending.signal.reason, parent.signal.reason);
    assert.equal(late.signal.reason, parent.signal.reason);
    assert.throws(() => workspaceDeadline(undefined, -1), RangeError);
  } finally {
    pending.dispose();
    late.dispose();
  }
});
