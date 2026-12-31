import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPermissionModePreset, DEFAULT_CONFIG, isFullAccessEnabled } from "@cobun-oven/config";
import { boundedTaskArgs, constrainManagedTask } from "./BoundedTask.js";

test("budgeted worker tools stay project-bound and never weaken existing write approvals", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  constrainManagedTask(config);
  assert.equal(config.permissions.requireApprovalForWrite, true);
  assert.equal(applyPermissionModePreset(config, "auto").ok, true);
  assert.equal(isFullAccessEnabled(config), true);
  constrainManagedTask(config);
  assert.equal(isFullAccessEnabled(config), false);
  assert.equal(config.permissions.protectSecrets, true);
  assert.equal(config.permissions.requireApprovalForBash, true);
  assert.doesNotMatch(boundedTaskArgs(1).join(" "), /edit_file|write_file|bash/);
  assert.match(boundedTaskArgs(1, true).join(" "), /edit_file,write_file/);
});
