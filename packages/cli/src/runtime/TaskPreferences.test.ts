import { it } from "node:test";
import { deepEqual, equal, throws } from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

it("does not grant full access when the accompanying state update is invalid", t => {
  const root = mkdtempSync(join(tmpdir(), "cobun-invalid-grant-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const home = join(root, "home");
  mkdirSync(home);
  writeLocalRuntimeState(root, { permissionMode: "auto" });
  throws(() =>
    writeTaskPreferences(root, { permissionMode: "auto", agentMaxIterations: -1 }, home)
  );
  equal(readTaskPreferences(root, home).permissionMode, undefined);
});

it("rejects a restored or half-committed grant even when both permission names match", t => {
  const root = mkdtempSync(join(tmpdir(), "cobun-grant-revision-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  mkdirSync(home);
  const file = join(root, ".cobun", "state.json");
  writeTaskPreferences(root, { permissionMode: "auto" }, home);
  const previous = readFileSync(file);
  writeTaskPreferences(root, { permissionMode: "strict" }, home);
  writeTaskPreferences(root, { permissionMode: "auto" }, home);
  writeLocalRuntimeState(root, { language: "zh" });
  equal(readTaskPreferences(root, home).permissionMode, "auto");
  writeFileSync(file, previous);
  equal(readTaskPreferences(root, home).permissionMode, "strict");
});
