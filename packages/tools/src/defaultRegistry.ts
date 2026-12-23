import { EditFileTool } from "./fs/editFile.js";
import { ApplyPatchTool } from "./fs/applyPatch.js";
import { GlobTool } from "./fs/glob.js";
import { GrepTool } from "./fs/grep.js";
import { ListFilesTool } from "./fs/listFiles.js";
import { ReadFileTool } from "./fs/readFile.js";
import { WriteFileTool } from "./fs/writeFile.js";
import { GitCommitTool } from "./git/gitCommit.js";
import { GitDiffTool } from "./git/gitDiff.js";
import { GitRestoreTool } from "./git/gitRestore.js";
import { GitStatusTool } from "./git/gitStatus.js";
import { DetectProjectTool } from "./project/detectProject.js";
import { FindSymbolReferencesTool } from "./project/findReferences.js";
import { InspectProjectTool } from "./project/inspectProject.js";
import { SearchSymbolsTool } from "./project/searchSymbols.js";
import { UpdatePlanTool } from "./session/updatePlan.js";
import { DocumentInspectorTool } from "./documents/DocumentInspector.js";
import type { CoBunTool } from "./types.js";
import type { ImageTurn } from "./documents/ImageReference.js";
import { configuredImageTool } from "./documents/ImageGeneration.js";
import { configuredVideoTool } from "./documents/VideoGeneration.js";
import { AudioTranscriptionTool } from "./documents/AudioTranscription.js";
import { ScreenshotCaptureTool } from "./screen/ScreenshotCapture.js";
import { AudioCaptureTool } from "./screen/AudioCapture.js";
import { AccessibilityTreeTool } from "./screen/AccessibilityTree.js";
import { BashTool } from "./shell/bash.js";
import { RunTestsTool } from "./shell/runTests.js";
import { WebFetchTool } from "./web/fetch.js";
import { WebSearchTool } from "./web/search.js";
import {
  GetBackgroundTaskOutputTool,
  KillBackgroundTaskTool,
  ListBackgroundTasksTool,
} from "./runtime/backgroundTaskTools.js";
import { toolRegistry, ToolRegistry } from "./registry.js";
import {
  ProviderProfileStore,
  getInstalledExtensionToolContributions,
  type CoBunConfig,
} from "@cobun-oven/config";
import { ExtensionProcessTool } from "./extensions/ExtensionProcessTool.js";

/** Register only the verified, runtime-only extension tool contributions. */
export function registerInstalledExtensionTools(
  registry: ToolRegistry,
  config: CoBunConfig,
): ToolRegistry {
  registry.registerAll(
    getInstalledExtensionToolContributions(config).map(contribution =>
      new ExtensionProcessTool(contribution)
    ),
  );
  return registry;
}

/** Expose only the generation providers explicitly configured by the operator. */
export function configuredMediaTools(config?: CoBunConfig, turn?: ImageTurn): CoBunTool[] {
  const snapshot = config ? new ProviderProfileStore().read() : undefined;
  const tools: CoBunTool[] = [];
  const video = configuredVideoTool(config, snapshot);
  const image = configuredImageTool(config, snapshot, turn);
  if (image) tools.push(image);
  if (video) tools.push(video);
  return tools;
}

const managedMedia = new WeakMap<ToolRegistry, Map<string, CoBunTool>>();

/** Refresh only our own registrations between runs, preserving restricted or replaced tools. */
export function refreshMediaTools(registry: ToolRegistry, config: CoBunConfig, turn?: ImageTurn) {
  const prior = managedMedia.get(registry);
  if (!prior) return;
  const next = configuredMediaTools(config, turn);
  for (const name of ["generate_image", "generate_video"]) {
    const previous = prior.get(name);
    if (registry.get(name) !== previous) continue;
    const tool = next.find(item => item.name === name);
    if (tool) {
      registry.register(tool, { replace: true });
      prior.set(name, tool);
    } else if (previous) {
      registry.unregister(name, previous);
      prior.delete(name);
    }
  }
}

/** Register the built-in tools into an explicitly chosen registry. */
export function registerDefaultTools(registry: ToolRegistry): ToolRegistry {
  const media = configuredMediaTools();
  registry.registerAll([
    ...media,
    new ReadFileTool(),
    new WriteFileTool(),
    new EditFileTool(),
    new ApplyPatchTool(),
    new ListFilesTool(),
    new GlobTool(),
    new GrepTool(),
    new BashTool(),
    new RunTestsTool(),
    new GetBackgroundTaskOutputTool(),
    new KillBackgroundTaskTool(),
    new ListBackgroundTasksTool(),
    new GitDiffTool(),
    new GitStatusTool(),
    new GitCommitTool(),
    new GitRestoreTool(),
    new DetectProjectTool(),
    new InspectProjectTool(),
    new SearchSymbolsTool(),
    new WebSearchTool("task"),
    new WebFetchTool(),
    new FindSymbolReferencesTool(),
    new UpdatePlanTool(),
    new DocumentInspectorTool(),
    new AudioTranscriptionTool(),
    new ScreenshotCaptureTool(),
    new AudioCaptureTool(),
    new AccessibilityTreeTool(),
  ]);
  managedMedia.set(registry, new Map(media.map(tool => [tool.name, tool])));
  return registry;
}

/** Create an isolated built-in registry for tests, plugins, or restricted modes. */
export function createDefaultToolRegistry(): ToolRegistry {
  return registerDefaultTools(new ToolRegistry());
}

/** Backwards-compatible process-wide registry used by the current agent runtime. */
export const defaultToolRegistry = registerDefaultTools(toolRegistry);
