import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { ProviderAuthActionSchema } from "../../workspace-protocol/ProviderAuth.js";
import { PROVIDER_FORM_PRESETS } from "./ProviderTemplates.js";

describe("provider form presets", () => {
  it("projects every built-in endpoint into a valid form option with public fields only", () => {
    expect(PROVIDER_FORM_PRESETS.map(preset => preset.id).sort()).toEqual(
      Object.keys(DEFAULT_CONFIG.providers).sort(),
    );
    for (const preset of PROVIDER_FORM_PRESETS) {
      expect(Object.keys(preset).sort()).toEqual(["baseUrl", "id", "name", "requiresApiKey"]);
      expect(preset.baseUrl).toBe(DEFAULT_CONFIG.providers[preset.id].baseUrl);
      expect(
        ProviderAuthActionSchema.safeParse({
          action: "save",
          preset: preset.id,
          baseUrl: preset.baseUrl,
        }).success,
      ).toBe(true);
    }
  });
});
