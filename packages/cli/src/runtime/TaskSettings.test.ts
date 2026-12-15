import { it } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { ConfigSchema } from "@cobun-oven/config";
import { prepareTaskSettings } from "./TaskSettings.js";

it("prepares one narrow preference change and defers live mutation until commit", () => {
  const config = ConfigSchema.parse({});
  const before = structuredClone(config);
  const prepared = prepareTaskSettings(config, {
    permissionMode: "strict",
    skillsEnabled: false,
    agentMaxIterations: 20,
    language: "zh",
    webSearchEnabled: false,
  });
  deepEqual(config, before);
  if (!prepared.ok) throw Error(prepared.message);
  deepEqual(prepared.state, {
    permissionMode: "strict",
    skills: { enabled: false },
    agentMaxIterations: 20,
    language: "zh",
  });
  prepared.apply();
  equal(config.language, "zh");
  equal(config.permissions.mode, "strict");
  equal(config.agent.maxIterations, 20);
  equal(config.skills.enabled, false);
  equal(config.tools.webSearch.enabled, false);
});

it("rejects invalid combinations without applying a permission or skill change", () => {
  const config = ConfigSchema.parse({});
  const before = structuredClone(config);
  equal(prepareTaskSettings(config, { permissionMode: "auto", skillsMaxActive: 1000 }).ok, false);
  deepEqual(config, before);
});
