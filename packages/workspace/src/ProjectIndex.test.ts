import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { detectProject, inspectVerificationCandidates } from "./index.js";

describe("shared project discovery", () => {
  it("still indexes Rust when the adjacent Node manifest exceeds the read limit", () => {
    const cwd = mkdtempSync(join(tmpdir(), "project-discovery-"));
    try {
      writeFileSync(join(cwd, "package.json"), " ".repeat(1024 * 1024 + 1));
      writeFileSync(join(cwd, "Cargo.toml"), "");
      expect(detectProject(cwd)).toMatchObject({
        packageManager: "cargo",
        testCommands: ["cargo test"],
        importantFiles: ["Cargo.toml"],
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("uses the same declared runner for a workspace summary and scaffold candidates", () => {
    const cwd = mkdtempSync(join(tmpdir(), "project-discovery-"));
    try {
      writeFileSync(
        join(cwd, "package.json"),
        JSON.stringify({
          packageManager: "bun@1.2.0",
          scripts: { test: "custom-test-runner" },
          dependencies: { react: "19" },
        }),
      );
      writeFileSync(join(cwd, "pnpm-lock.yaml"), "");
      expect(detectProject(cwd)).toMatchObject({
        packageManager: "bun",
        frameworks: ["React"],
        testCommands: ["bun run test"],
      });
      expect(inspectVerificationCandidates(cwd)).toMatchObject({
        suites: { test: "bun run test" },
        warnings: [expect.stringContaining("disagree")],
      });
      writeFileSync(join(cwd, "package.json"), '{"scripts":{"test":"node test.js"}}');
      writeFileSync(join(cwd, "bun.lock"), "");
      expect(detectProject(cwd).packageManager).toBeUndefined();
      expect(inspectVerificationCandidates(cwd).suites).toEqual({});
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

it("only advertises supported languages, frameworks and runnable verification scripts", () => {
  const cwd = mkdtempSync(join(tmpdir(), "project-evidence-"));
  try {
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({
        dependencies: { "@nestjs/core": "1" },
        scripts: { test: 'echo "Error: no test specified" && exit 1', lint: " " },
      }),
    );
    writeFileSync(join(cwd, "pyproject.toml"), "[project]\nname = 'example'");
    expect(detectProject(cwd)).toMatchObject({
      detectedLanguages: ["javascript", "python"],
      frameworks: ["NestJS"],
      testCommands: [],
      lintCommands: [],
    });
    writeFileSync(join(cwd, "tsconfig.json"), "{}");
    writeFileSync(join(cwd, "pytest.ini"), "[pytest]");
    expect(detectProject(cwd)).toMatchObject({
      detectedLanguages: ["javascript", "typescript", "python"],
      testCommands: ["python -m pytest"],
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
