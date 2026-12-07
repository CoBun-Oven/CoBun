import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "./testing/support.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  allowedPackageImports,
  findBrowserScriptBudgetFailures,
  findArchitectureFailures,
  findHotspotBudgetFailures,
} from "./verify-architecture.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("architecture contract", () => {
  it("keeps the current workspace dependency direction valid", () => {
    expect(findArchitectureFailures(repositoryRoot)).toEqual([]);
  });

  it("does not allow presentation or orchestration layers below shared", () => {
    expect(allowedPackageImports["@cobun-oven/shared"]).toEqual([]);
    expect(allowedPackageImports["@cobun-oven/tui"]).toEqual([]);
    expect(allowedPackageImports["@cobun-oven/core"]).not.toContain(
      "@cobun-oven/cobun",
    );
  });

  it("allows the workspace UI to use the browser contract but rejects runtime imports", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-workspace-boundary-"));
    try {
      const cli = join(root, "packages", "cli");
      const ui = join(cli, "src", "workspace-ui");
      mkdirSync(ui, { recursive: true });
      writeFileSync(join(cli, "package.json"), JSON.stringify({ name: "@cobun-oven/cobun" }));
      writeFileSync(
        join(ui, "view.ts"),
        'import "../workspace-protocol.js";\nimport "../runtime/webui/WebUiRuntime.js";\n',
      );
      expect(findArchitectureFailures(root)).toEqual([
        expect.stringContaining("../runtime/webui/WebUiRuntime.js"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps reviewed hotspot files from growing without an extraction review", () => {
    expect(findHotspotBudgetFailures(repositoryRoot)).toEqual([]);
  });
});

describe("browser type migration budget", () => {
  it("allows the current typed controllers and bounded legacy shell", () => {
    expect(findBrowserScriptBudgetFailures(repositoryRoot)).toEqual([]);
  });
  it("rejects a new unchecked browser script", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-browser-budget-"));
    try {
      const directory = join(
        root,
        "packages",
        "cli",
        "src",
        "workspace-ui",
      );
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "WebUiClientUnsafe.ts"),
        "export const SCRIPT = String.raw`function unchecked(value) { return value.missing; }`;\n",
      );
      expect(findBrowserScriptBudgetFailures(root)).toEqual([
        expect.stringContaining("strictly typed browser controller"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
