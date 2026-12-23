import assert from "node:assert/strict";
import { it } from "../../../scripts/testing/support.mjs";
import { DEFAULT_CONFIG, roleModel } from "./index.js";

it("keeps every automatic lane on the selected provider without erasing preferences", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.provider.default = "hearth";
  config.models.default = "studio";
  const profile = config.providers.hearth = {
    type: "openai-compatible" as const,
    models: ["studio", "lite", "hidden", "gpt-image-2"],
    hiddenModels: ["hidden"],
  };
  for (const role of ["fast", "coder", "planner", "reviewer", "summarizer"] as const)
    assert.equal(roleModel(config, role), "studio");
  config.models.fast = "lite";
  assert.equal(roleModel(config, "fast"), "lite");
  profile.models.splice(1, 1);
  assert.equal(roleModel(config, "fast"), "studio");
  assert.equal(config.models.fast, "lite");
  for (const id of ["hidden", "gpt-image-2"]) {
    config.models.fast = id;
    assert.equal(roleModel(config, "fast"), "studio");
  }
  config.provider.default = "deepseek";
  config.models.default = "deepseek-flash";
  assert.equal(roleModel(config, "coder"), "deepseek-v4-pro");
  config.models.default = "openrouter/free";
  assert.equal(roleModel(config, "coder"), "openrouter/free");
});
