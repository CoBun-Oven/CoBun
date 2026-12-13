import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { exportSessionTranscript } from "./SessionTranscriptExport.js";

describe("SessionTranscriptExport", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "cobun-export-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("exports redacted Markdown and JSON transcripts inside workspace boundaries", () => {
    const secret = "sk-1234567890abcdef1234567890abcdef1234567890abcdef";
    const history = [
      {
        id: "m1",
        role: "user" as const,
        createdAt: "2026-12-07T00:00:00.000Z",
        content: [{ type: "text" as const, text: `Help check ${secret}` }],
      },
      {
        id: "m2",
        role: "assistant" as const,
        createdAt: "2026-12-07T00:00:01.000Z",
        content: [
          { type: "redacted_thinking" as const, data: "encrypted-fixture" },
          { type: "text" as const, text: "Checked auth config cleanly." },
        ],
      },
    ];
    const md = exportSessionTranscript(
      tempDir,
      "",
      { sessionId: "sess_1", title: "Audit Auth", provider: "deepseek", model: "deepseek-flash" },
      history,
    );
    expect(md.format).toBe("markdown");
    expect(md.path.endsWith(".md")).toBe(true);
    const content = readFileSync(md.path, "utf8");
    expect(content).toContain("# Audit Auth");
    expect(content).not.toContain(secret);

    const json = exportSessionTranscript(
      tempDir,
      "json exports/out.json",
      { sessionId: "sess_1" },
      history,
    );
    expect(json.format).toBe("json");
    const exported = readFileSync(json.path, "utf8");
    expect(JSON.parse(exported).sessionId).toBe("sess_1");
    expect(exported).not.toContain("encrypted-fixture");

    expect(() => exportSessionTranscript(tempDir, "../escape.md", { sessionId: "sess_1" }, history))
      .toThrow();
  });
});
