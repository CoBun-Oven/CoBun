import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { inspectSchedules } from "./WebUiInspections.js";
import type { WebUiOptions } from "./WebUiContracts.js";

test("schedule actions are bound to the active Task, provider, and project", t => {
  const root = mkdtempSync(join(tmpdir(), "cb-web-inspect-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "a"), other = join(root, "b");
  mkdirSync(cwd);
  mkdirSync(other);
  const options: WebUiOptions = {
    cwd,
    config: DEFAULT_CONFIG,
    workspaceMode: "task",
    loop: { getSessionId: () => "one" },
  };
  const call = (body: object, changes: Partial<WebUiOptions> = {}) =>
    inspectSchedules(
      { ...options, ...changes },
      { sessionId: "one", ...body },
      join(root, "daemon"),
    );
  const list = { action: "list" };
  const { provider, model } = call(list);
  const add = {
    action: "add",
    provider,
    model,
    runs: 2,
    minutes: 1440,
    budget: 1,
    next: Date.now() + 60000,
    prompt: "check changes",
  };
  for (const patch of [
    { cwd: other },
    { model: "another" },
    { provider: "other" },
    { sessionId: "two" },
    { runs: 1 },
    { next: 0 },
    { budget: 0 },
  ])
    assert.throws(() => call({ ...add, ...patch }));
  assert.throws(() => call(add, { workspaceMode: "chat" }));
  const [job] = call(add).jobs;
  assert.equal(job.budget, 0.5);
  assert.deepEqual(call(add).jobs, [job]);
  assert.deepEqual(call(list, { cwd: other }).jobs, []);
  assert.throws(() => call({ action: "remove", id: job.id }, { cwd: other }));
  assert.equal(call(list).jobs.length, 1);
});
