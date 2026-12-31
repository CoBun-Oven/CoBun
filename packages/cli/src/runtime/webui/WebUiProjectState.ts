import { realpathSync } from "node:fs";
import { redactSecrets } from "@cobun-oven/shared";
import type { WebUiOptions } from "./WebUiContracts.js";
import { projectPathKey } from "../../workspace-protocol/ProjectHandoff.js";
import { type WorkspaceRoute } from "../../workspace-protocol/Routes.js";

type Entry = ReturnType<NonNullable<WebUiOptions["getProjects"]>>[number];

function currentProject(cwd: string, entries: Entry[]) {
  const match = (path: string) =>
    entries.find(item => projectPathKey(item.path) === projectPathKey(path));
  const exact = match(cwd);
  if (exact || !entries.length) return exact;
  try {
    return match(realpathSync.native(cwd));
  } catch {
    return undefined;
  }
}

/** Resolve registry identity before redacting display paths, including symlinked workspaces. */
export function projectSnapshot(cwd: string, entries: Entry[]) {
  const active = currentProject(cwd, entries);
  return {
    workspaceProjectId: active?.id,
    projectArchivedAt: active?.archivedAt,
    projects: entries.filter(project => project && typeof project.path === "string").slice(0, 200)
      .map(project => ({
        id: String(project.id || "").slice(0, 64),
        path: redactSecrets(project.path).slice(0, 4096),
        name: redactSecrets(project.name || "CoBun").slice(0, 200),
        lastOpenedAt: typeof project.lastOpenedAt === "string"
          ? project.lastOpenedAt.slice(0, 64)
          : "",
        available: project.available === true,
        ...(project.pinnedAt ? { pinnedAt: project.pinnedAt } : {}),
        ...(project.archivedAt ? { archivedAt: project.archivedAt } : {}),
      })),
  };
}

const chatMutations = new Set<WorkspaceRoute>([
  "sendChat",
  "startTask",
  "reviewSelection",
  "editMemory",
  "comparison",
  "inspections",
  "maintainRuntime",
  "changeSession",
  "inputQueue",
  "review",
  "controlAgent",
  "backgroundTask",
  "saveDraft",
  "uploadAttachment",
  "openBrowser",
]);

/** Enforce the inherited archive on writes from all WebUI tabs, including stale clients. */
export function archiveBlocksRequest(route: WorkspaceRoute, options: WebUiOptions) {
  return chatMutations.has(route)
    && Boolean(currentProject(options.cwd, options.getProjects?.() ?? [])?.archivedAt);
}
