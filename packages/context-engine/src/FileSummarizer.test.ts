import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "../../../scripts/testing/support.mjs";
import { FileSummarizer } from "./FileSummarizer.js";

describe("FileSummarizer", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-file-summary-"));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it("summarizes bounded regular files", async () => {
    writeFileSync(join(cwd, "example.ts"), "one\ntwo\nthree\n");

    const result = await new FileSummarizer(cwd).summarize("example.ts", 2);

    expect(result.summary).toContain("total lines: 4");
    expect(result.excerpt).toBe("one\ntwo\n... [TRUNCATED] ...");
  });

  it("counts UTF-8 bytes and redacts credentials before clipping file contents", async () => {
    const content = "你好\nAPI_KEY=" + "a".repeat(48);
    writeFileSync(join(cwd, "config.txt"), content);
    const result = await new FileSummarizer(cwd).summarize("config.txt");
    expect(result.summary).toContain(Buffer.byteLength(content) + " bytes");
    expect(result.excerpt).toContain("***REDACTED***");
  });
  it("rejects oversized files without materializing them", async () => {
    const filePath = join(cwd, "oversized.txt");
    writeFileSync(filePath, "");
    truncateSync(filePath, 2 * 1024 * 1024 + 1);

    const result = await new FileSummarizer(cwd).summarize("oversized.txt");

    expect(result.excerpt).toBe("");
    expect(result.summary).toContain("limit");
  });
});
