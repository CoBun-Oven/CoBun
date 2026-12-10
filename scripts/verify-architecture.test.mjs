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
      const protocol = join(cli, "src", "workspace-protocol");
      mkdirSync(protocol);
      const providers = join(cli, "src", "runtime", "providers");
      mkdirSync(providers, { recursive: true });
      writeFileSync(join(providers, "Service.ts"), 'import "../webui/Route.js";');
      writeFileSync(join(protocol, "Feature.ts"), 'import "../runtime/State.js";');
      writeFileSync(join(cli, "package.json"), JSON.stringify({ name: "@cobun-oven/cobun" }));
      writeFileSync(
        join(ui, "view.ts"),
        'import "../workspace-protocol/Feature.js";\nimport "../runtime/webui/WebUiRuntime.js";\n',
      );
      expect(findArchitectureFailures(root).sort()).toEqual([
        expect.stringContaining("../webui/Route.js"),
        expect.stringContaining("../runtime/State.js"),
        expect.stringContaining("../runtime/webui/WebUiRuntime.js"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects relative cross-package imports and workspace subpaths", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-package-entries-"));
    try {
      const pkg = join(root, "packages", "session");
      mkdirSync(join(pkg, "src"), { recursive: true });
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cobun-oven/session" }));
      writeFileSync(
        join(pkg, "src", "Store.ts"),
        'import "../../shared/src/privateStorage.js";\nimport "@cobun-oven/shared/src/paths.js";',
      );
      expect(findArchitectureFailures(root)).toEqual([
        expect.stringContaining("public entry"),
        expect.stringContaining("workspace package subpath"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the permitted package graph acyclic", () => {
    const complete = new Set();
    function visit(name, ancestors) {
      if (complete.has(name)) return;
      expect(ancestors, name).not.toContain(name);
      for (const dependency of allowedPackageImports[name]) visit(dependency, [...ancestors, name]);
      complete.add(name);
    }
    for (const name of Object.keys(allowedPackageImports)) visit(name, []);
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
        "new-feature",
      );
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "PanelStyles.ts"),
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
