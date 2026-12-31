import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { ConfigSchema } from "@cobun-oven/config";
import {
  getActiveSlashMatches,
  getSlashMatchHint,
  type SlashCompletionContext,
} from "./TuiSlashCompletion.js";
import { selectActiveSlashSuggestion } from "./TuiInputHelpers.js";
function context(input: string): SlashCompletionContext {
  return {
    input,
    hidden: false,
    config: ConfigSchema.parse({}),
    candidates: {
      commands: ["/add", "/chat"],
      commandDetails: [],
      files: ["src/main.ts"],
      sessions: ["session-one"],
    },
  };
}
describe("terminal slash completion", () => {
  it("keeps read-only file flags and filters non-command input", () => {
    expect(getActiveSlashMatches(context("/add --read-only main"))).toContain(
      "/add --read-only src/main.ts",
    );
    expect(getActiveSlashMatches(context("ordinary text"))).toEqual([]);
    expect(getActiveSlashMatches({ ...context("/add"), hidden: true })).toEqual(
      [],
    );
  });
  it("uses the session catalog and localized descriptions", () => {
    expect(getActiveSlashMatches(context("/chat switch one"))).toContain(
      "/chat switch session-one",
    );
    const ctx = context("/chat");
    ctx.config!.language = "zh";
    expect(getSlashMatchHint(ctx, "/chat switch session-one")).toBe(
      "切换到该聊天",
    );
  });

  it("completes inline @file mentions cleanly without disturbing plain text", () => {
    const matches = getActiveSlashMatches(context("inspect @main"));
    expect(matches).toEqual(["@src/main.ts"]);
    expect(getSlashMatchHint(context("inspect @main"), "@src/main.ts")).toContain("@mention");
    expect(selectActiveSlashSuggestion("inspect @main", matches, 0)).toBe(
      "inspect @src/main.ts ",
    );
    expect(getActiveSlashMatches(context("mail me@main"))).toEqual([]);
  });
});

it("inserts one quoted file token for paths containing spaces", () => {
  const request = context("inspect @main");
  request.candidates!.files = ["src/main copy.ts"];
  const matches = getActiveSlashMatches(request);
  expect(selectActiveSlashSuggestion(request.input, matches, 0)).toBe(
    'inspect @"src/main copy.ts" ',
  );
});
