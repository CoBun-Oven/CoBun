import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  preProcessFile,
  createSourceFile,
  ScriptTarget,
  isTaggedTemplateExpression,
  isPropertyAccessExpression,
  isElementAccessExpression,
  isStringLiteral,
  isIdentifier,
  isParenthesizedExpression,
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
  "packages/core/src/agent/AgentLoop.ts": 2485,
  "packages/core/src/agent/orchestration/Orchestrator.ts": 690,
  "packages/core/src/agent/orchestration/AgentTaskScheduler.ts": 290,
  "packages/core/src/agent/orchestration/AgentChildRunner.ts": 160,
  "packages/tools/src/runtime/BackgroundTaskRuntime.ts": 470,
  "packages/tools/src/runtime/background/TaskHistory.ts": 390,
  "packages/tools/src/runtime/background/CommandProcess.ts": 130,
  "packages/config/src/ConfigLoader.ts": 135,
  "packages/core/src/agent/turn/SerialToolExecution.ts": 450,
  "packages/core/src/agent/turn/AgentToolAdmission.ts": 260,
  "packages/core/src/tool-runtime/ToolRuntime.ts": 190,
  "packages/permissions/src/PermissionEngine.ts": 110,
  "packages/permissions/src/PathPolicy.ts": 190,
  "packages/permissions/src/ToolOperation.ts": 135,
  // Terminal state stays here; system status and slash catalogs are pure views.
  "packages/cli/src/tui/FullscreenTui.ts": 2870,
  "packages/cli/src/runtime/CommandRouter.ts": 2705,
  // Zod 4 prefault preserves v3 defaults; Prettier expands the resourceTemplates field by 3 lines.
  "packages/mcp/src/MCPClient.ts": 820,
  "packages/mcp/src/StreamableHttpMCPClient.ts": 910,
  "packages/mcp/src/McpSessionOperations.ts": 460,
  "packages/core/src/agent/McpRuntimeManager.ts": 300,
  "packages/core/src/agent/mcp/ServerSession.ts": 310,
  "packages/core/src/agent/mcp/ServerCatalog.ts": 200,
  "packages/config/src/extensions/InstalledExtensions.ts": 315,
  "packages/cli/src/runtime/ExtensionManager.ts": 650,
  // Provider identities dispatch requests. Serialization, protocol state and transport have separate owners.
  "packages/model-providers/src/openai-compatible/OpenAICompatibleProvider.ts": 300,
  "packages/model-providers/src/anthropic-compatible/AnthropicCompatibleProvider.ts": 235,
  "packages/model-providers/src/deepseek/DeepSeekResponsesApi.ts": 125,
  "packages/model-providers/src/deepseek/DeepSeekProvider.ts": 310,
  "packages/cli/src/workspace-ui/WebUiPage.ts": 1459,
  "packages/cli/src/workspace-ui/WebUiClientSession.ts": 1306,
  "packages/cli/src/workspace-ui/WebUiClientBindings.ts": 1435,
  "packages/cli/src/workspace-ui/styles/WebUiInspectorStyles.ts": 1477,
  // owner retains authentication, dispatch, instance binding, and shutdown.
  "packages/cli/src/runtime/webui/WebUiRuntime.ts": 1150,
  "packages/context-engine/src/indexing/SymbolIndexer.ts": 760,
  "packages/context-engine/src/ContextPackBuilder.ts": 155,
  "packages/context-engine/src/retrieval/WorkspaceRetrievalService.ts": 545,
  "packages/core/src/agent/compaction/HistoryCompaction.ts": 310,
  // Keep session persistence and recovery in their domain modules.
  "packages/session/src/SessionStore.ts": 255,
  "packages/session/src/SessionManager.ts": 490,
  "packages/session/src/runs/TurnReceiptStore.ts": 340,
  "packages/daemon/src/DaemonServer.ts": 835,
  "packages/daemon/src/DaemonStore.ts": 690,
  "packages/daemon/src/DaemonTaskService.ts": 150,
  "packages/daemon/src/DaemonTaskRuntime.ts": 395,
  "packages/daemon/src/DaemonTaskStorage.ts": 265,
});

/** Existing presentation scripts may shrink; new browser logic must be typed. */
export const legacyBrowserScriptLineBudgets = Object.freeze({
  "WebUiClient.ts": 6,
  "WebUiClientBindings.ts": 1423,
  "WebUiClientCapabilities.ts": 345,
  "WebUiClientContext.ts": 256,
  "WebUiClientFoundation.ts": 670,
  "WebUiClientMessages.ts": 833,
  "WebUiClientPalette.ts": 146,
  "WebUiClientSelect.ts": 254,
  "WebUiClientSession.ts": 1282,
  "WebUiClientSlashCommands.ts": 280,
});

/** Recognize String.raw by syntax even if a formatter split or commented the access.
 * @param {import("typescript").Expression} node
 */
function isRawStringTag(node) {
  while (isParenthesizedExpression(node)) node = node.expression;
  if (!isPropertyAccessExpression(node) && !isElementAccessExpression(node)) return false;
  let receiver = node.expression;
  while (isParenthesizedExpression(receiver)) receiver = receiver.expression;
  if (!isIdentifier(receiver) || receiver.text !== "String") return false;
  return isPropertyAccessExpression(node)
    ? node.name.text === "raw"
    : isStringLiteral(node.argumentExpression) && node.argumentExpression.text === "raw";
}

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
        && isRawStringTag(node.tag)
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

// Index writers and retrieval readers share search primitives without importing each other.
const contextLayers = new Map([
  ["search", new Set(["search"])],
  ["indexing", new Set(["indexing", "search"])],
  ["retrieval", new Set(["retrieval", "indexing", "search"])],
  ["assembly", new Set(["assembly"])],
  ["skills", new Set(["skills"])],
]);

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
        if (specifier.startsWith(".")) {
          const target = relative(sourceDirectory, resolve(sourceFile, "..", specifier)).replaceAll(
            "\\",
            "/",
          );
          if (packageName === "@cobun-oven/daemon") {
            const wire = /^Daemon(?:Api|Client|Protocol|AuditProtocol|EventFrames)\.ts$/.test(
              sourcePath,
            );
            const durable = /^Daemon(?:TaskStorage|Store|EventJournal|ExecutionGuard)\.ts$/.test(
              sourcePath,
            );
            if (wire && !/^Daemon(?:Api|Protocol|AuditProtocol|EventFrames)\.[jt]s$/.test(target))
              failures.push(
                `${sourcePath}: client contracts cannot import daemon hosts or storage (${specifier})`,
              );
            if (
              durable
              && /^Daemon(?:Server|Client|Api|TaskRuntime|TaskService|QueueScheduler)\.[jt]s$/.test(
                target,
              )
            )
              failures.push(
                `${sourcePath}: persistence must remain independent of dispatch and transport (${specifier})`,
              );
            if (sourcePath === "DaemonQueueScheduler.ts")
              failures.push(
                `${sourcePath}: scheduling must use injected revision and dispatch functions (${specifier})`,
              );
          }
          if (
            packageName === "@cobun-oven/tools" && sourcePath.startsWith("runtime/background/")
            && !target.startsWith("runtime/background/")
          ) {
            failures.push(
              `${sourcePath}: command supervision and storage must stay independent of tool registration (${specifier})`,
            );
          }
          if (
            packageName === "@cobun-oven/core"
            && /^agent\/orchestration\/(AgentBatch|AgentTaskGraph|AgentTaskScheduler|AgentOwnership)\.ts$/
              .test(sourcePath)
            && !/^agent\/orchestration\/(AgentBatch|AgentTaskGraph|AgentTaskScheduler|AgentOwnership)(?:\.[jt]s)?$/
              .test(target)
          ) {
            failures.push(
              `${sourcePath}: scheduling must stay independent of agent execution and worktrees (${specifier})`,
            );
          }
          if (
            packageName === "@cobun-oven/mcp" && sourcePath !== "index.ts"
            && /^(?:MCPClient|StreamableHttpMCPClient|index)(?:\.[jt]s)?$/.test(target)
          ) {
            failures.push(
              `${sourcePath}: shared MCP logic and transports must stay independent (${specifier})`,
            );
          }
          if (
            packageName === "@cobun-oven/core" && sourcePath.startsWith("agent/mcp/")
            && !target.startsWith("agent/mcp/")
          ) {
            failures.push(
              `${sourcePath}: server sessions must use explicit runtime ports (${specifier})`,
            );
          }
          if (packageName === "@cobun-oven/config") {
            const owner = sourcePath.split("/")[0];
            const forbidden = owner === "loading"
              ? /^(?:credentials|extensions)(?:\/|$)/
              : /^(?:loading)(?:\/|$)/;
            if (
              ["loading", "credentials", "extensions"].includes(owner)
              && (forbidden.test(target) || /^(?:index|ConfigLoader)(?:\.[jt]s)?$/.test(target))
            ) {
              failures.push(
                `${sourcePath}: configuration components must remain independent of host composition (${specifier})`,
              );
            }
          }
          if (packageName === "@cobun-oven/model-providers") {
            const layer = sourcePath.split("/")[0];
            if (
              (layer === "transport" || layer === "request") && !target.startsWith(layer + "/")
              && !/^types(?:\.[jt]s)?$/.test(target)
            ) {
              failures.push(
                `${sourcePath}: provider ${layer} must remain independent of wire adapters (${specifier})`,
              );
            }
            if (sourcePath !== "index.ts" && /^(?:index|utils)(?:\.[jt]s)?$/.test(target)) {
              failures.push(
                `${sourcePath}: provider modules must import their direct dependencies (${specifier})`,
              );
            }
          }
          if (packageName === "@cobun-oven/context-engine") {
            const layer = sourcePath.split("/")[0];
            const dependencies = contextLayers.get(layer);
            if (
              dependencies && !dependencies.has(target.split("/")[0])
              && !/^(?:cachePaths|types|ContextAccess|FileSummarizer)(?:\.[jt]s)?$/.test(target)
            ) {
              failures.push(
                `${sourcePath}: context layers must follow the assembly and search dependency order (${specifier})`,
              );
            }
          }
          if (
            packageName === "@cobun-oven/core" && sourcePath.startsWith("agent/compaction/")
            && /^(?:agent\/(?:AgentLoop|HistoryBudgetController|ContextWindowManager)|index)(?:\.[jt]s)?$|^agent\/turn\//
              .test(target)
          ) {
            failures.push(
              `${sourcePath}: history compaction must stay independent of turn orchestration (${specifier})`,
            );
          }
        }
        if (
          packageName === "@cobun-oven/session"
          && /^(?:storage|history|runs|audit)\//.test(sourcePath)
          && specifier.startsWith(".")
        ) {
          const target = relative(sourceDirectory, resolve(sourceFile, "..", specifier)).replaceAll(
            "\\",
            "/",
          );
          if (/^(?:SessionManager|SessionStore|index)(?:\.[jt]s)?$/.test(target))
            failures.push(
              `${sourcePath}: session modules must use domain dependencies or explicit ports (${specifier})`,
            );
        }
        if (
          packageName === "@cobun-oven/core" && sourcePath.startsWith("tool-runtime/")
          && specifier.startsWith(".")
        ) {
          const target = relative(sourceDirectory, resolve(sourceFile, "..", specifier)).replaceAll(
            "\\",
            "/",
          );
          if (!target.startsWith("tool-runtime/")) {
            failures.push(
              `${sourcePath}: tool runtime must remain independent of host orchestration (${specifier})`,
            );
          }
        }
        if (
          packageName === "@cobun-oven/core" && sourcePath.startsWith("agent/turn/")
          && specifier.startsWith(".")
        ) {
          const target = relative(sourceDirectory, resolve(sourceFile, "..", specifier)).replaceAll(
            "\\",
            "/",
          );
          if (/^(?:agent\/AgentLoop|index)(?:\.[jt]s)?$/.test(target)) {
            failures.push(
              `${sourcePath}: turn phases must depend on explicit ports, not the loop or core barrel (${specifier})`,
            );
          }
        }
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
