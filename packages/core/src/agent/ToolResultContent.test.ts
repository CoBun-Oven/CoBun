import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { buildToolResultContent, TOOL_ERROR_MAX_CHARS } from "./ToolResultContent.js";

describe("tool result content", () => {
  it("keeps partial file navigation visible and redacts the excerpt", () => {
    const text = buildToolResultContent("read_file", {
      ok: true,
      data: "API_KEY=secret-value\n" + "z".repeat(26000),
      metadata: { fileWindow: "Partial read. Continue with startLine=300." },
    });
    expect(text).toContain("startLine=300");
    expect(text).not.toContain("secret-value");
    expect(text.length).toBeLessThanOrEqual(24000);
  });

  it("distinguishes an unavailable index and partial caller results from exhaustive evidence", () => {
    expect(
      buildToolResultContent("search_symbols", {
        ok: true,
        data: [],
        display: "Index unavailable",
      }),
    ).toBe("Index unavailable");
    expect(
      buildToolResultContent("find_symbol_references", {
        ok: true,
        data: [{ file: "a.ts" }],
        metadata: { truncated: true },
      }),
    ).toContain("Partial references");
  });

  it("redacts and bounds failed tool output", () => {
    const content = buildToolResultContent("bash", {
      ok: false,
      error: `API_KEY=secret-value ${"x".repeat(12_000)}`,
    });

    expect(content).not.toContain("secret-value");
    expect(content.length).toBeLessThanOrEqual(TOOL_ERROR_MAX_CHARS);
    expect(content).toContain("truncated for context budget");
  });

  it("keeps bounded stdout and stderr with a failed command", () => {
    const content = buildToolResultContent("bash", {
      ok: false,
      error: "Command exited with non-zero status 1.",
      display:
        "Stdout:\npreflight started\n\nStderr:\nAssertionError: expected 2, got 3\n\nExit code: 1",
    });

    expect(content).toContain("non-zero status 1");
    expect(content).toContain("preflight started");
    expect(content).toContain("AssertionError: expected 2, got 3");
    expect(content).toContain("Exit code: 1");
  });

  it("keeps links and publication dates while compacting structured search results", () => {
    const content = buildToolResultContent("web_search", {
      ok: true,
      data: [
        "[1] Title: CoBun release",
        "Link: https://example.com/release",
        "Published: 2026-12-05T11:00:00Z",
        "Summary: Verified release evidence.",
      ].join("\n"),
      display: "release query",
    });

    expect(content).toContain("web_search result: release query");
    expect(content).toContain("https://example.com/release");
    expect(content).toContain("Published: 2026-12-05T11:00:00Z");
    expect(content).toContain("Results kept for reasoning: 1/1");
  });
});
