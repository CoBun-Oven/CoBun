import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { mkdtempSync, rmSync, symlinkSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "../../../../scripts/testing/support.mjs";
import { collectContextFiles, selectContextFiles } from "./ContextFiles.js";

describe("context file admission", () => {
  it("checks both the requested and resolved workspace paths", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-admission-"));
    try {
      const config = structuredClone(DEFAULT_CONFIG);
      config.permissions.protectedPaths.push("private/**");
      mkdirSync(join(cwd, "private"));
      writeFileSync(join(cwd, "private", "file.ts"), "private");
      symlinkSync(join(cwd, "private"), join(cwd, "alias"), "junction");
      expect(
        selectContextFiles(
          cwd,
          ["alias/file.ts", "private/file.ts", "../outside.ts"].map(path => ({
            path,
            reason: "test",
          })),
          config,
        ),
      ).toEqual([]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
  it("stops scheduling reads as soon as the turn is cancelled", async () => {
    let reads = 0;
    const controller = new AbortController();
    const files = Array.from({ length: 40 }, (_, i) => ({ path: i + ".ts", reason: "test" }));
    const result = collectContextFiles(
      files,
      {
        async summarize() {
          reads++;
          await Promise.resolve();
          controller.abort();
          return { summary: "summary", excerpt: "excerpt" };
        },
      },
      1024,
      controller.signal,
    );
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).toBe(8);
  });
});
