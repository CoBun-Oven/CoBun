import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { BUILTIN_SLASH_COMMANDS, SLASH_COMMAND_DEFINITIONS } from "./SlashCommandCatalog.js";

describe("SlashCommandCatalog", () => {
  it("keeps the Web UI command reserved", () => {
    expect(BUILTIN_SLASH_COMMANDS).toContain("/webui");
    expect(BUILTIN_SLASH_COMMANDS).toContain("/language");
    expect(new Set(BUILTIN_SLASH_COMMANDS).size).toBe(
      BUILTIN_SLASH_COMMANDS.length,
    );
  });

  it("keeps localized discovery metadata complete and unique", () => {
    expect(SLASH_COMMAND_DEFINITIONS.map(({ command }) => command)).toEqual(
      BUILTIN_SLASH_COMMANDS,
    );
    for (const definition of SLASH_COMMAND_DEFINITIONS) {
      expect(definition.description.en.trim()).not.toBe("");
      expect(definition.description.zh.trim()).not.toBe("");
      expect(definition.description["zh-TW"].trim()).not.toBe("");
      expect(typeof definition.webSuggested).toBe("boolean");
      for (const suggestion of definition.suggestions ?? []) {
        expect(suggestion.value).not.toBe("");
        expect(suggestion.description.en.trim()).not.toBe("");
        expect(suggestion.description.zh.trim()).not.toBe("");
        expect(suggestion.description["zh-TW"].trim()).not.toBe("");
      }
    }
  });
});
