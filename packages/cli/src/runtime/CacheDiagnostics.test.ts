import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { buildCacheDiagnostics } from "./CacheDiagnostics.js";

describe("CacheDiagnostics", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports cache slab churn without requiring prompt contents", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-cache-diagnostics-"));
    dirs.push(cwd);
    const slabDir = join(cwd, ".cobun", "cache-slabs");
    mkdirSync(slabDir, { recursive: true });
    writeFileSync(
      join(slabDir, "new.json"),
      JSON.stringify({
        hash: "new",
        systemHash: "s",
        toolSchemaHash: "new-tools",
        model: "deepseek-flash",
        tokenEstimate: 1200,
        lastPrimedAt: "2026-07-01T00:01:00.000Z",
        telemetry: [
          {
            recordedAt: "2026-07-01T00:02:00.000Z",
            inputTokens: 1000,
            hitTokens: 900,
            missTokens: 100,
            hitRate: 0.9,
            degraded: false,
            apiFormat: "chat-completions",
          },
          {
            recordedAt: "2026-07-01T00:03:00.000Z",
            inputTokens: 100,
            hitTokens: 0,
            missTokens: 100,
            hitRate: 0,
            degraded: false,
            apiFormat: "chat-completions",
          },
        ],
      }),
    );
    writeFileSync(
      join(slabDir, "old.json"),
      JSON.stringify({
        hash: "old",
        systemHash: "s",
        toolSchemaHash: "old-tools",
        model: "deepseek-flash",
        tokenEstimate: 1000,
        lastPrimedAt: "2026-07-01T00:00:00.000Z",
      }),
    );

    const report = buildCacheDiagnostics(cwd);

    expect(report).toContain("Cache slab churn: 2 retained");
    expect(report).toContain("stable delta +200t");
    expect(report).toContain("hash changed");
    expect(report).toContain("Prefix differences for this model · tool schemas");
    expect(buildCacheDiagnostics(cwd, "zh")).toContain("近期加权 82%");
    expect(report).toContain("route=chat-completions");
    expect(report).toContain("recent avg 82%");
    expect(report).not.toContain("stable prefix");
  });

  it("ignores oversized cache metadata", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-cache-diagnostics-"));
    dirs.push(cwd);
    const slabDir = join(cwd, ".cobun", "cache-slabs");
    mkdirSync(slabDir, { recursive: true });
    writeFileSync(join(slabDir, "oversized.json"), "x".repeat(256 * 1024 + 1));

    expect(buildCacheDiagnostics(cwd)).toContain(
      "No readable cache slab metadata",
    );
  });
});
