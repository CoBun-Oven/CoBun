import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { formatPaletteSkillLabel, isReservedPlaceholderSkill } from "./WebUiClientPalette.js";
import {
  computeSlashMenuLayout,
  extractTrailingSkillMention,
  filterSkillCompletions,
} from "./WebUiClientSlashCommands.js";

describe("composer $skill autocomplete and palette skill formatting", () => {
  it("extracts trailing $skill tokens at prompt start or after whitespace without matching mid-word $", () => {
    expect(extractTrailingSkillMention("$")).toEqual({ start: 0, query: "" });
    expect(extractTrailingSkillMention("$ui-craft")).toEqual({ start: 0, query: "ui-craft" });
    expect(extractTrailingSkillMention("请用 $deep-web")).toEqual({
      start: 3,
      query: "deep-web",
    });
    expect(extractTrailingSkillMention("price$100")).toBeNull();
    expect(extractTrailingSkillMention("$ui-craft-polish 审查首页")).toBeNull();
  });

  it("filters out disabled, draft, and reserved placeholder skills from $ autocomplete", () => {
    const catalog = {
      enabled: true,
      maxActive: 3,
      skills: [
        {
          name: "ui-craft-polish",
          displayName: "UI Craft & Visual Polish",
          shortDescription: "Audit and polish web frontends",
          disabled: false,
        },
        {
          name: "mcm-draft",
          description: "Reserved placeholder for a future MCM/ICM workflow.",
          disabled: false,
        },
        {
          name: "pending-skill",
          description: "Needs review",
          reviewStatus: "draft",
          disabled: false,
        },
        {
          name: "off-skill",
          description: "Disabled",
          disabled: true,
        },
      ],
    };
    const matches = filterSkillCompletions(catalog, { start: 3, end: 6, query: "ui" });
    expect(matches).toEqual([
      {
        command: "$ui-craft-polish",
        usage: "UI Craft & Visual Polish",
        description: "Audit and polish web frontends",
        insertRange: { start: 3, end: 6, text: "$ui-craft-polish " },
        custom: false,
      },
    ]);
    expect(filterSkillCompletions(catalog, { start: 0, end: 1, query: "" }).map(m => m.command))
      .toEqual(["$ui-craft-polish"]);
  });

  it("identifies reserved placeholder skills and formats palette display labels cleanly", () => {
    expect(isReservedPlaceholderSkill({ name: "mcm-draft" })).toBe(true);
    expect(
      isReservedPlaceholderSkill({
        name: "future-skill",
        description: "Reserved placeholder for future work.",
      }),
    ).toBe(true);
    expect(
      isReservedPlaceholderSkill({
        name: "ui-craft-polish",
        description: "Audit, design, and polish web frontends.",
      }),
    ).toBe(false);

    expect(
      formatPaletteSkillLabel({
        name: "ui-craft-polish",
        displayName: "UI Craft & Visual Polish",
      }),
    ).toBe("$ui-craft-polish · UI Craft & Visual Polish");
    expect(formatPaletteSkillLabel({ name: "cumcm-draft", displayName: "cumcm-draft" })).toBe(
      "$cumcm-draft",
    );
  });

  it("clamps slash menu height to viewport bounds and flips upward when landing space below is cramped", () => {
    // Landing screen with moderate space below: stays below and fits cleanly above the bottom edge.
    const landingFit = computeSlashMenuLayout({
      composerTop: 550,
      composerBottom: 668,
      boundsTop: 52,
      boundsBottom: 860,
      preferBottom: true,
      headingHeight: 30,
    });
    expect(landingFit.placement).toBe("bottom");
    expect(landingFit.resultsMaxHeight).toBe(138);
    expect(668 + 8 + 30 + landingFit.resultsMaxHeight).toBeLessThanOrEqual(860 - 12);

    // Landing screen in a shorter viewport: flips upward instead of clipping rows at the bottom.
    const landingFlip = computeSlashMenuLayout({
      composerTop: 430,
      composerBottom: 548,
      boundsTop: 52,
      boundsBottom: 680,
      preferBottom: true,
      headingHeight: 30,
    });
    expect(landingFlip.placement).toBe("top");
    expect(landingFlip.resultsMaxHeight).toBe(288);

    // Active thread: opens upward and caps cleanly inside the conversation viewport.
    const threadTop = computeSlashMenuLayout({
      composerTop: 690,
      composerBottom: 810,
      boundsTop: 52,
      boundsBottom: 860,
      preferBottom: false,
      headingHeight: 30,
    });
    expect(threadTop.placement).toBe("top");
    expect(threadTop.resultsMaxHeight).toBe(288);
  });
});
