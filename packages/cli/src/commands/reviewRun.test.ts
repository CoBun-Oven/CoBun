import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import {
  buildLocalReviewPrompt,
  collectLocalReviewDiff,
  parseReviewArtifactJson,
} from "./reviewRun.js";

describe("local AI review runner helpers", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-review-run-"));
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["config", "user.email", "test@cobun.dev"], { cwd });
    execFileSync("git", ["config", "user.name", "CoBun Test"], { cwd });
    writeFileSync(join(cwd, "index.ts"), "export const a = 1;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd });
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it("collects clean, unstaged, staged, and invalid-ref errors safely", () => {
    const clean = collectLocalReviewDiff(cwd);
    expect(clean).toMatchObject({ ok: true, files: [], diff: "" });

    writeFileSync(join(cwd, "index.ts"), "export const a = 2;\n", "utf8");
    const working = collectLocalReviewDiff(cwd);
    expect(working.ok).toBe(true);
    expect(working.files).toEqual(["index.ts"]);
    expect(working.diff).toContain("+export const a = 2;");
    expect(buildLocalReviewPrompt(working)).toContain("working-tree");

    execFileSync("git", ["add", "index.ts"], { cwd });
    const staged = collectLocalReviewDiff(cwd, { staged: true });
    expect(staged.ok).toBe(true);
    expect(staged.scopeLabel).toBe("staged");
    expect(staged.diff).toContain("+export const a = 2;");

    const badRef = collectLocalReviewDiff(cwd, { base: "--exec=evil" });
    expect(badRef.ok).toBe(false);
    expect(badRef.error).toContain("Invalid git base ref");
  });

  it("extracts and validates ReviewArtifact JSON blocks from model output", () => {
    const markdown = [
      "Review complete.",
      "```json",
      JSON.stringify({
        verdict: "rejected",
        feedback: "Missing boundary check",
        findings: [
          {
            id: "F1",
            severity: "P1",
            title: "Path traversal",
            file: "src/fs.ts",
            line: 12,
            evidence: "No resolveSafePath call",
            impact: "Outside file overwrite",
            remediation: "Call resolveSafePath",
            disposition: "open",
          },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseReviewArtifactJson(markdown);
    expect(parsed).toMatchObject({
      schemaVersion: 1,
      verdict: "rejected",
      findings: [expect.objectContaining({ id: "F1", severity: "P1" })],
    });
  });
});
