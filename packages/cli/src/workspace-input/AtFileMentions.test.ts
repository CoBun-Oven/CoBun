import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
  formatFileMention,
  extractReferencedWorkspaceFiles,
  extractTrailingAtMention,
  rankAtFileCandidates,
} from "./AtFileMentions.js";

describe("AtFileMentions", () => {
  it("detects trailing @file queries while ignoring email addresses", () => {
    expect(extractTrailingAtMention("@src/app")).toEqual({ start: 0, query: "src/app" });
    expect(extractTrailingAtMention("inspect @web/Client.ts")).toEqual({
      start: 8,
      query: "web/Client.ts",
    });
    expect(extractTrailingAtMention("email user@example.com")).toBeNull();
    expect(extractTrailingAtMention("hello @")).toEqual({ start: 6, query: "" });
    expect(extractTrailingAtMention("hello @src done")).toBeNull();
  });

  it("ranks exact and basename matches ahead of deeper path matches", () => {
    const files = [
      "packages/docs/WebUiReadme.md",
      "packages/cli/src/workspace-ui/WebUiClientBrowser.ts",
      "src/Browser.ts",
    ];
    expect(rankAtFileCandidates(files, "browser")).toEqual([
      "src/Browser.ts",
      "packages/cli/src/workspace-ui/WebUiClientBrowser.ts",
    ]);
  });

  it("extracts valid workspace file mentions and ignores non-existent tokens", () => {
    const files = ["src/main.ts", "packages/cli/src/index.ts"];
    expect(
      extractReferencedWorkspaceFiles(
        "Review @src/main.ts, @packages/cli/src/index.ts and @missing.ts.",
        files,
      ),
    ).toEqual(["src/main.ts", "packages/cli/src/index.ts"]);
  });
});

it("round-trips full filenames, never attaching prefixes or nested mentions", () => {
  const paths = ["docs/方案 A @notes.md", 'note"one".md', "hello@2x.png", "src/app.ts"];
  expect(formatFileMention(paths[3])).toBe("@src/app.ts");
  expect(formatFileMention(paths[0])).toBe('@"docs/方案 A @notes.md"');
  const files = [...paths, "docs/方案", "notes.md"];
  expect(extractReferencedWorkspaceFiles(paths.map(formatFileMention).join(", "), files)).toEqual(
    paths,
  );
  for (const prompt of [
    '@"docs/方案 A @notes.md"bad',
    '@"docs/方案 A @notes.md',
    '@"../private"',
    '@"bogus @notes.md"',
  ]) {
    expect(extractReferencedWorkspaceFiles(prompt, files)).toEqual([]);
  }
  expect(extractTrailingAtMention('查看 @"docs/方案 A')).toEqual({
    start: 3,
    query: "docs/方案 A",
  });
  expect(extractTrailingAtMention('查看 @"docs/方案 A"')).toBeNull();
});
