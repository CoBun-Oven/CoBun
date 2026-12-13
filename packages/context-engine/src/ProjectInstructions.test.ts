import { afterEach, describe, expect, it } from "../../../scripts/testing/support.mjs";
import { symlinkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { loadProjectInstructions } from "./ProjectInstructions.js";

describe("project instruction loading", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });

  it("combines dedicated conventions in deterministic order and labels provenance", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-instructions-"));
    roots.push(root);
    mkdirSync(join(root, ".helix"), { recursive: true });
    writeFileSync(join(root, "AGENTS.md"), "agent rule", "utf8");
    writeFileSync(join(root, "CLAUDE.md"), "claude rule", "utf8");
    writeFileSync(
      join(root, ".helix", "instructions.md"),
      "helix rule",
      "utf8",
    );

    const result = loadProjectInstructions(root);
    expect(result.indexOf("AGENTS.md")).toBeLessThan(
      result.indexOf("CLAUDE.md"),
    );
    expect(result.indexOf("CLAUDE.md")).toBeLessThan(
      result.indexOf(".helix/instructions.md"),
    );
    expect(result).toContain("agent rule");
    expect(result).toContain("helix rule");
    expect(result).toMatch(/^## CoBun instruction source: AGENTS\.md/m);
  });

  it("refuses instruction directories redirected out of the workspace", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-guidance-"));
    const outside = mkdtempSync(join(tmpdir(), "cobun-other-"));
    roots.push(root, outside);
    mkdirSync(join(outside, "rules"));
    writeFileSync(join(outside, "AGENTS.md"), "outside-root");
    writeFileSync(join(outside, "rules", "extra.md"), "outside-rule");
    symlinkSync(outside, join(root, ".agents"), "junction");
    expect(loadProjectInstructions(root, [], { includeUserGlobal: false })).toBe("");
  });

  it("uses README only when no dedicated instruction file exists", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-instructions-readme-"));
    roots.push(root);
    writeFileSync(join(root, "README.md"), "readme guidance", "utf8");
    expect(loadProjectInstructions(root)).toContain("readme guidance");

    writeFileSync(join(root, "AGENTS.md"), "dedicated guidance", "utf8");
    const result = loadProjectInstructions(root);
    expect(result).toContain("dedicated guidance");
    expect(result).not.toContain("readme guidance");
  });

  it("loads nested instructions only for relevant workspace paths", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-instructions-scoped-"));
    roots.push(root);
    mkdirSync(join(root, "packages", "billing"), { recursive: true });
    writeFileSync(
      join(root, "packages", "billing", "AGENTS.md"),
      "billing module rule",
      "utf8",
    );
    writeFileSync(join(root, "README.md"), "readme guidance", "utf8");

    const result = loadProjectInstructions(root, [
      "packages/billing/src/invoice.ts",
    ]);
    expect(result).toContain("billing module rule");
    expect(result).not.toContain("readme guidance");
    expect(result).toContain("packages/billing/AGENTS.md");
  });

  it("loads modular rules directories, honors frontmatter path globs, user-global rules, and CLI extraRules", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-instructions-modular-"));
    const fakeHome = mkdtempSync(join(tmpdir(), "cobun-instructions-home-"));
    roots.push(root, fakeHome);

    mkdirSync(join(fakeHome, ".cobun"), { recursive: true });
    writeFileSync(join(fakeHome, ".cobun", "AGENTS.md"), "user global style", "utf8");

    mkdirSync(join(root, ".cobun", "rules"), { recursive: true });
    mkdirSync(join(root, ".claude", "rules"), { recursive: true });
    writeFileSync(
      join(root, ".cobun", "rules", "01-always.md"),
      "always active rule",
      "utf8",
    );
    writeFileSync(
      join(root, ".claude", "rules", "ts-only.md"),
      [
        "---",
        "paths:",
        '  - "src/**/*.ts"',
        "---",
        "strict typescript rule",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(root, ".cobun", "rules", "py-only.md"),
      '---\nglobs: ["**/*.py"]\n---\npython formatting rule',
      "utf8",
    );

    const rendered = loadProjectInstructions(root, ["src/app.ts"], {
      userHomeDir: fakeHome,
      extraRules: ["Always prefer atomic writes"],
    });
    expect(rendered).toContain("user global style");
    expect(rendered).toContain("always active rule");
    expect(rendered).toContain("strict typescript rule");
    expect(rendered).not.toContain("python formatting rule");
    expect(rendered).toContain("Always prefer atomic writes");
    expect(rendered).toContain("user:~/.cobun/AGENTS.md");
    expect(rendered).toContain(".cobun/rules/01-always.md");
    expect(rendered).toContain("cli-rule-#1");
  });
});
