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

  it("rejects reverse dependencies in context assembly, search and history compaction", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-context-layers-"));
    try {
      for (const [name, layer, dependency] of [
        ["context-engine", "search", "../indexing/SymbolIndexer.js"],
        ["context-engine", "indexing", "../retrieval/WorkspaceRetrievalService.js"],
        ["context-engine", "assembly", "../ContextPackBuilder.js"],
        ["core", "agent/compaction", "../AgentLoop.js"],
      ]) {
        const pkg = join(root, "packages", name);
        const dir = join(pkg, "src", layer);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cobun-oven/" + name }));
        writeFileSync(join(dir, "Example.ts"), `import "${dependency}";`);
      }
      expect(findArchitectureFailures(root)).toHaveLength(4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps provider transport and canonical requests independent of protocol implementations", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-provider-boundaries-"));
    try {
      const pkg = join(root, "packages", "model-providers");
      for (const layer of ["transport", "request"]) {
        const dir = join(pkg, "src", layer);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, "Example.ts"),
          [
            'import "./Local.js";',
            'import "../types.js";',
            'import "../deepseek/DeepSeekV4.js";',
          ].join("\n"),
        );
      }
      writeFileSync(
        join(pkg, "package.json"),
        JSON.stringify({ name: "@cobun-oven/model-providers" }),
      );
      const failures = findArchitectureFailures(root);
      expect(failures).toHaveLength(2);
      for (const failure of failures) expect(failure).toContain("DeepSeekV4");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps configuration source parsing independent of credential stores and host wiring", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-config-boundary-"));
    try {
      const pkg = join(root, "packages", "config");
      const dir = join(pkg, "src", "loading");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cobun-oven/config" }));
      writeFileSync(
        join(dir, "Input.ts"),
        [
          'import "../schema.js";',
          'import "../credentials/Credentials.js";',
          'import "../ConfigLoader.js";',
        ].join("\n"),
      );
      expect(findArchitectureFailures(root)).toEqual([
        expect.stringContaining("Credentials.js"),
        expect.stringContaining("ConfigLoader.js"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("isolates shared tool execution from Task orchestration and the core barrel", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-tool-runtime-"));
    try {
      const core = join(root, "packages", "core");
      const runtime = join(core, "src", "tool-runtime");
      mkdirSync(runtime, { recursive: true });
      writeFileSync(join(core, "package.json"), JSON.stringify({ name: "@cobun-oven/core" }));
      writeFileSync(
        join(runtime, "Runtime.ts"),
        [
          'import "./ToolScheduler.js";',
          'import "../agent/StepRunner.js";',
          'import "../index.js";',
        ].join("\n"),
      );
      expect(findArchitectureFailures(root)).toEqual([
        expect.stringContaining("../agent/StepRunner.js"),
        expect.stringContaining("../index.js"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps turn phases independent of the loop and its public barrel", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-turn-boundary-"));
    try {
      const core = join(root, "packages", "core");
      const turn = join(core, "src", "agent", "turn");
      mkdirSync(turn, { recursive: true });
      writeFileSync(join(core, "package.json"), JSON.stringify({ name: "@cobun-oven/core" }));
      writeFileSync(
        join(turn, "Phase.ts"),
        [
          'import type { AgentLoop } from "../AgentLoop.js";',
          'import "./AgentRunPorts.js";',
          'import "../AgentRunOutcome.js";',
          'import "../../index.js";',
        ].join("\n"),
      );
      expect(findArchitectureFailures(root)).toEqual([
        expect.stringContaining("../AgentLoop.js"),
        expect.stringContaining("../../index.js"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps session storage, recovery, history and audit independent of the public facades", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-session-architecture-"));
    try {
      const session = join(root, "packages", "session");
      const layers = ["storage", "runs", "history", "audit"];
      for (const layer of layers) {
        const directory = join(session, "src", layer);
        mkdirSync(directory, { recursive: true });
        writeFileSync(
          join(directory, "Logic.ts"),
          [
            'import "../types.js";',
            'import "../SessionStore.js";',
            'import type { SessionManager } from "../SessionManager.js";',
            'import "../index.js";',
          ].join("\n"),
        );
      }
      writeFileSync(join(session, "package.json"), JSON.stringify({ name: "@cobun-oven/session" }));
      const failures = findArchitectureFailures(root);
      for (const layer of layers)
        expect(failures.filter(message => message.startsWith(layer + "/"))).toHaveLength(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
        [
          "export const SCRIPT = String.raw`function unchecked(value) { return value.missing; }`;",
          "const formatted = String\n  .raw`code`;",
          "const computed = (String['raw'])`code`;",
          "const commented = String /* editor */ .raw`code`;",
          "const ignored = other.raw`code`;",
          "const WEB_UI_PANEL_STYLES = String\n  .raw`.class { display:flex; }`;",
        ].join("\n"),
      );
      expect(findBrowserScriptBudgetFailures(root)).toEqual([
        expect.stringContaining("PanelStyles.ts: 4 unchecked browser-script lines"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
