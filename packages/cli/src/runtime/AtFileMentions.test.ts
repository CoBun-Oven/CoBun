import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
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
