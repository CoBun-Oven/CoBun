import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  preProcessFile,
  createSourceFile,
  ScriptTarget,
  isTaggedTemplateExpression,
  isVariableDeclaration,
  forEachChild,
} from "typescript";

import { allowedPackageImports } from "./architecture/PackageGraph.mjs";
import { listProductionSources } from "./architecture/SourceFiles.mjs";
export { allowedPackageImports };

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
/**
 * Hotspot budgets prevent already-large composition modules from growing
 * silently. A budget is a guardrail for intentional extraction, not a demand
 * for mechanical line-count splitting.
 */
export const hotspotLineBudgets = Object.freeze({
  // Model/tool admission, edit review, MCP, hooks and run evidence have independent owners.
  // Preserve lifecycle ordering in the loop and keep extracted owners bounded.
  "packages/core/src/agent/AgentLoop.ts": 4540,
  // Terminal state stays here; system status and slash catalogs are pure views.
  "packages/cli/src/tui/FullscreenTui.ts": 2870,
  "packages/cli/src/runtime/CommandRouter.ts": 2705,
  // Zod 4 prefault preserves v3 defaults; Prettier expands the resourceTemplates field by 3 lines.
  "packages/mcp/src/MCPClient.ts": 1801,
  "packages/mcp/src/StreamableHttpMCPClient.ts": 1580,
  "packages/model-providers/src/openai-compatible/OpenAICompatibleProvider.ts": 1560,
  "packages/cli/src/workspace-ui/WebUiPage.ts": 1459,
  "packages/cli/src/workspace-ui/WebUiClientSession.ts": 1560,
  "packages/cli/src/workspace-ui/WebUiClientBindings.ts": 1670,
  "packages/cli/src/workspace-ui/styles/WebUiInspectorStyles.ts": 1477,
  // owner retains authentication, dispatch, instance binding, and shutdown.
  "packages/cli/src/runtime/webui/WebUiRuntime.ts": 1150,
  "packages/context-engine/src/indexing/SymbolIndexer.ts": 760,
  "packages/session/src/SessionStore.ts": 961,
  "packages/daemon/src/DaemonServer.ts": 965,
});

/** Existing presentation scripts may shrink; new browser logic must be typed. */
export const legacyBrowserScriptLineBudgets = Object.freeze({
  "WebUiClient.ts": 6,
  "WebUiClientBindings.ts": 1670,
  "WebUiClientCapabilities.ts": 345,
  "WebUiClientContext.ts": 256,
  "WebUiClientFoundation.ts": 1076,
  "WebUiClientMessages.ts": 980,
  "WebUiClientPalette.ts": 183,
  "WebUiClientSelect.ts": 254,
  "WebUiClientSession.ts": 1560,
  "WebUiClientSlashCommands.ts": 280,
});

/**
 * Reject new unchecked browser fragments and growth in the remaining legacy shell.
 * @param {string} root
 * @returns {string[]}
 */
export function findBrowserScriptBudgetFailures(root) {
  const directory = join(root, "packages", "cli", "src", "workspace-ui");
  const failures = [];
  for (const file of listProductionSources(directory)) {
    const path = relative(directory, file).replaceAll("\\", "/");
    const source = readFileSync(file, "utf8");
    const ast = createSourceFile(path, source, ScriptTarget.Latest, true);
    let rawLines = 0;
    const visit = (node) => {
      if (
        isTaggedTemplateExpression(node)
        && node.tag.getText(ast) === "String.raw"
      ) {
        const style = path.endsWith("Styles.ts") && isVariableDeclaration(node.parent)
          && /^WEB_UI_[A-Z_]+_STYLES$/.test(node.parent.name.getText(ast));
        if (!style) rawLines += node.template.getText(ast).split("\n").length;
      }
      forEachChild(node, visit);
    };
    visit(ast);
    if (rawLines > (legacyBrowserScriptLineBudgets[path] ?? 0)) {
      failures.push(
        `${path}: ${rawLines} unchecked browser-script lines exceeds the migration budget ${
          legacyBrowserScriptLineBudgets[path] ?? 0
        }; use a strictly typed browser controller`,
      );
    }
  }
  return failures;
}

function workspacePackageName(directory) {
  try {
    return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
      .name;
  } catch {
    return undefined;
  }
}

/**
 * Check both declared imports and the stronger architectural layer policy.
 * @param {string} root
 * @returns {string[]}
 */
export function findArchitectureFailures(root) {
  const failures = [];
  const packagesRoot = resolve(root, "packages");
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packageDirectory = join(packagesRoot, entry.name);
    const sourceDirectory = join(packageDirectory, "src");
    const packageName = workspacePackageName(packageDirectory);
    if (!packageName) {
      failures.push(
        `${
          relative(root, packageDirectory).replaceAll("\\", "/")
        }: package.json has no package name`,
      );
      continue;
    }
    if (
      !Object.prototype.hasOwnProperty.call(allowedPackageImports, packageName)
    ) {
      failures.push(`${packageName}: missing architecture contract`);
      continue;
    }

    const allowed = new Set(allowedPackageImports[packageName]);
    for (const sourceFile of listProductionSources(sourceDirectory)) {
      const source = readFileSync(sourceFile, "utf8");
      const importedFiles = preProcessFile(source, true, true).importedFiles;
      const sourcePath = relative(sourceDirectory, sourceFile).replaceAll("\\", "/");
      for (const importedFile of importedFiles) {
        const specifier = importedFile.fileName;
        if (packageName === "@cobun-oven/cobun" && sourcePath.startsWith("workspace-ui/")) {
          const target = relative(sourceDirectory, resolve(sourceFile, "..", specifier))
            .replaceAll("\\", "/");
          const sharedContract = target.startsWith("workspace-protocol/")
            || target.startsWith("workspace-input/");
          if (
            specifier.startsWith("@cobun-oven/")
            || (specifier.startsWith(".") && !target.startsWith("workspace-ui/") && !sharedContract)
          ) {
            failures.push(
              `${sourcePath}: workspace presentation may only use the UI and shared browser contracts (${specifier})`,
            );
          }
        }
        if (packageName === "@cobun-oven/cobun" && sourcePath.startsWith("runtime/providers/")) {
          const target = relative(sourceDirectory, resolve(sourceFile, "..", specifier)).replaceAll(
            "\\",
            "/",
          );
          if (
            ["node:http", "http"].includes(specifier)
            || (specifier.startsWith(".")
              && (target.startsWith("runtime/webui/") || target.startsWith("workspace-ui/")))
          ) {
            failures.push(
              `${sourcePath}: provider services must not import HTTP or presentation adapters (${specifier})`,
            );
          }
        }
        const sharedLayer = sourcePath.split("/")[0];
        if (
          packageName === "@cobun-oven/cobun"
          && (sharedLayer === "workspace-protocol" || sharedLayer === "workspace-input")
        ) {
          const target = relative(sourceDirectory, resolve(sourceFile, "..", specifier)).replaceAll(
            "\\",
            "/",
          );
          const internal = specifier.startsWith(".") && target.startsWith(sharedLayer + "/");
          const schema = sharedLayer === "workspace-protocol" && specifier === "zod";
          if (!internal && !schema)
            failures.push(`${sourcePath}: ${sharedLayer} may not depend on ${specifier}`);
        }
        if (specifier.startsWith(".")) {
          const target = relative(packageDirectory, resolve(sourceFile, "..", specifier));
          if (target === ".." || target.startsWith(".." + sep)) {
            failures.push(
              `${packageName}/${sourcePath}: import workspace packages through their public entry (${specifier})`,
            );
          }
        }
        const dependency = importedFilesPackageName(specifier);
        if (dependency && specifier !== dependency) {
          failures.push(
            `${packageName}/${sourcePath}: unexported workspace package subpath (${specifier})`,
          );
        }

        if (!dependency || dependency === packageName) continue;
        if (!allowed.has(dependency)) {
          failures.push(
            `${
              relative(root, sourceFile).replaceAll("\\", "/")
            }: ${packageName} may not import ${dependency}`,
          );
        }
      }
    }
  }
  return failures;
}

/**
 * Return focused diagnostics when a known hotspot grows beyond its reviewed
 * baseline. Missing files are failures because a rename must update this
 * contract deliberately instead of silently dropping the guard.
 * @param {string} root
 * @returns {string[]}
 */
export function findHotspotBudgetFailures(root) {
  const failures = [];
  for (const [relativePath, budget] of Object.entries(hotspotLineBudgets)) {
    const file = resolve(root, relativePath);
    let lineCount;
    try {
      const raw = readFileSync(file, "utf8");
      lineCount = raw.split(/\r?\n/u).length - (raw.endsWith("\n") ? 1 : 0);
    } catch {
      failures.push(`${relativePath}: hotspot file is missing`);
      continue;
    }
    if (lineCount > budget) {
      failures.push(
        `${relativePath}: ${lineCount} lines exceeds reviewed hotspot budget ${budget}; extract a focused module or update the budget with review evidence`,
      );
    }
  }
  return failures;
}

function importedFilesPackageName(specifier) {
  if (!specifier.startsWith("@cobun-oven/")) return undefined;
  return specifier.split("/").slice(0, 2).join("/");
}

function main() {
  const failures = [
    ...findArchitectureFailures(repositoryRoot),
    ...findHotspotBudgetFailures(repositoryRoot),
    ...findBrowserScriptBudgetFailures(repositoryRoot),
  ];
  if (failures.length > 0) {
    throw new Error(
      `Architecture verification failed:\n${
        failures
          .map((failure) => `- ${failure}`)
          .join("\n")
      }`,
    );
  }
  console.log(
    "✔ Workspace package dependency direction matches the architecture contract.",
  );
}

if (
  process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
