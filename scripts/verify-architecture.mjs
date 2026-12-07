import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  preProcessFile,
  createSourceFile,
  ScriptTarget,
  isTaggedTemplateExpression,
  forEachChild,
} from "typescript";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

/**
 * The package graph is deliberately explicit.  A package may depend on a
 * lower layer only when it is listed here; this keeps new features from
 * quietly turning `core` or `cli` into a dependency sink.
 */
export const allowedPackageImports = Object.freeze({
  "@cobun-oven/shared": [],
  "@cobun-oven/config": ["@cobun-oven/shared"],
  "@cobun-oven/chat": ["@cobun-oven/model-providers"],
  "@cobun-oven/model-providers": ["@cobun-oven/shared"],
  "@cobun-oven/permissions": ["@cobun-oven/shared", "@cobun-oven/config"],
  "@cobun-oven/sandbox": ["@cobun-oven/shared", "@cobun-oven/config"],
  "@cobun-oven/session": ["@cobun-oven/shared"],
  "@cobun-oven/tools": [
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/sandbox",
  ],
  "@cobun-oven/context-engine": [
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/tools",
    "@cobun-oven/model-providers",
  ],
  "@cobun-oven/mcp": [
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/tools",
  ],
  "@cobun-oven/core": [
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/model-providers",
    "@cobun-oven/tools",
    "@cobun-oven/permissions",
    "@cobun-oven/sandbox",
    "@cobun-oven/context-engine",
    "@cobun-oven/session",
    "@cobun-oven/mcp",
  ],
  "@cobun-oven/acp": ["@cobun-oven/shared", "@cobun-oven/config"],
  "@cobun-oven/daemon": ["@cobun-oven/shared"],
  "@cobun-oven/tui": [],
  "@cobun-oven/cobun": [
    "@cobun-oven/chat",
    "@cobun-oven/tools",
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/core",
    "@cobun-oven/tui",
    "@cobun-oven/model-providers",
    "@cobun-oven/context-engine",
    "@cobun-oven/permissions",
    "@cobun-oven/session",
    "@cobun-oven/mcp",
    "@cobun-oven/acp",
    "@cobun-oven/daemon",
    "@cobun-oven/sandbox",
  ],
});

/**
 * Hotspot budgets prevent already-large composition modules from growing
 * silently. A budget is a guardrail for intentional extraction, not a demand
 * for mechanical line-count splitting.
 */
export const hotspotLineBudgets = Object.freeze({
  // Model/tool admission, edit review, MCP, hooks and run evidence have independent owners.
  // Preserve lifecycle ordering in the loop and keep extracted owners bounded.
  "packages/core/src/agent/AgentLoop.ts": 4610,
  // Terminal state stays here; system status and slash catalogs are pure views.
  "packages/cli/src/tui/FullscreenTui.ts": 2870,
  "packages/cli/src/runtime/CommandRouter.ts": 2680,
  // Zod 4 prefault preserves v3 defaults; Prettier expands the resourceTemplates field by 3 lines.
  "packages/mcp/src/MCPClient.ts": 1801,
  "packages/mcp/src/StreamableHttpMCPClient.ts": 1580,
  "packages/model-providers/src/openai-compatible/OpenAICompatibleProvider.ts": 1560,
  "packages/cli/src/workspace-ui/WebUiPage.ts": 1459,
  "packages/cli/src/workspace-ui/WebUiClientSession.ts": 1530,
  "packages/cli/src/workspace-ui/WebUiClientBindings.ts": 1560,
  "packages/cli/src/workspace-ui/styles/WebUiInspectorStyles.ts": 1477,
  // owner retains authentication, dispatch, instance binding, and shutdown.
  "packages/cli/src/runtime/webui/WebUiRuntime.ts": 1150,
  "packages/context-engine/src/SymbolIndexer.ts": 1067,
  "packages/session/src/SessionStore.ts": 961,
  "packages/daemon/src/DaemonServer.ts": 965,
});

/** Existing presentation scripts may shrink; new browser logic must be typed. */
export const legacyBrowserScriptLineBudgets = Object.freeze({
  "WebUiClient.ts": 6,
  "WebUiClientBindings.ts": 1560,
  "WebUiClientCapabilities.ts": 345,
  "WebUiClientContext.ts": 256,
  "WebUiClientFoundation.ts": 1076,
  "WebUiClientMessages.ts": 925,
  "WebUiClientPalette.ts": 183,
  "WebUiClientSelect.ts": 254,
  "WebUiClientSession.ts": 1530,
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
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (
      !entry.isFile()
      || !/^WebUiClient.*[.]ts$/.test(entry.name)
      || entry.name.endsWith(".test.ts")
    )
      continue;
    const source = readFileSync(join(directory, entry.name), "utf8");
    const ast = createSourceFile(entry.name, source, ScriptTarget.Latest, true);
    let rawLines = 0;
    const visit = (node) => {
      if (
        isTaggedTemplateExpression(node)
        && node.tag.getText(ast) === "String.raw"
      )
        rawLines += node.template.getText(ast).split("\n").length;
      forEachChild(node, visit);
    };
    visit(ast);
    if (rawLines > (legacyBrowserScriptLineBudgets[entry.name] ?? 0)) {
      failures.push(
        `${entry.name}: ${rawLines} unchecked browser-script lines exceeds the migration budget ${
          legacyBrowserScriptLineBudgets[entry.name] ?? 0
        }; use a strictly typed browser controller`,
      );
    }
  }
  return failures;
}

function listSourceFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__" && entry.name !== "fixtures") {
        files.push(...listSourceFiles(entryPath));
      }
      continue;
    }
    if (
      /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u.test(entry.name)
      && !/\.(?:bench|e2e|spec|test)\.[cm]?[jt]sx?$/u.test(entry.name)
    ) {
      files.push(entryPath);
    }
  }
  return files;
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
    for (const sourceFile of listSourceFiles(sourceDirectory)) {
      const source = readFileSync(sourceFile, "utf8");
      const importedFiles = preProcessFile(source, true, true).importedFiles;
      const sourcePath = relative(sourceDirectory, sourceFile).replaceAll("\\", "/");
      for (const importedFile of importedFiles) {
        const specifier = importedFile.fileName;
        if (packageName === "@cobun-oven/cobun" && sourcePath.startsWith("workspace-ui/")) {
          const target = relative(sourceDirectory, resolve(sourceFile, "..", specifier))
            .replaceAll("\\", "/");
          const sharedContract = target === "workspace-protocol.js"
            || target === "commands/SlashCommandCatalog.js"
            || target === "runtime/AtFileMentions.js";
          if (
            specifier.startsWith("@cobun-oven/")
            || (specifier.startsWith(".") && !target.startsWith("workspace-ui/") && !sharedContract)
          ) {
            failures.push(
              `${sourcePath}: workspace presentation may only use the UI and shared browser contracts (${specifier})`,
            );
          }
        }
        const dependency = importedFilesPackageName(specifier);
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
