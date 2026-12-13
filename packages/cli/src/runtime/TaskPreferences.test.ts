import { it } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeLocalRuntimeState } from "./LocalRuntimeState.js";
import { readTaskPreferences, writeTaskPreferences } from "./TaskPreferences.js";

it("binds permission choices to one host and checkout, independent of project metadata", t => {
  const root = mkdtempSync(join(tmpdir(), "cobun-task-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, other, project, copy] = ["home", "other", "project", "copy"].map(name =>
    join(root, name)
  );
  for (const dir of [home, other, project, copy]) mkdirSync(dir);
  const state = { lastModel: "saved", permissionMode: "auto" as const };
  writeLocalRuntimeState(project, state);
  deepEqual(readTaskPreferences(project, home), { lastModel: "saved" });
  writeTaskPreferences(project, state, home);
  deepEqual(readTaskPreferences(project, home), state);
  equal(readTaskPreferences(project, other).permissionMode, undefined);
  writeLocalRuntimeState(copy, state);
  equal(readTaskPreferences(copy, home).permissionMode, undefined);
  writeTaskPreferences(project, { permissionMode: "strict" }, home);
  writeLocalRuntimeState(project, state);
  equal(readTaskPreferences(project, home).permissionMode, "strict");
});
