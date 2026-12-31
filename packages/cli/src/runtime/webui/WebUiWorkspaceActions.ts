import { mediaModelOptions } from "@cobun-oven/tools";
import { listWebUiProviderProfiles } from "../providers/ProviderAuthService.js";
import { saveSidebarOrder } from "../SidebarOrder.js";
import { retryLocalStateWrite } from "@cobun-oven/shared";
import { ProviderProfileStore } from "@cobun-oven/config";
import { rememberConversationModel } from "../ConversationModels.js";
import { z } from "zod";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, relative, resolve } from "node:path";
import { resolveSkillDirectories } from "@cobun-oven/context-engine";
import { SessionStore, TurnReceiptStore } from "@cobun-oven/session";
import type { WorkspaceActionRoute } from "../../workspace-protocol/Routes.js";
import { defaultTaskDirectory, isChatPromotion, standaloneTaskStore } from "../ChatWorkspace.js";
import { inspectSessionMoveArtifacts } from "../ConversationArtifacts.js";
import { persistUiLayoutPatch } from "../UiLayoutState.js";
import { createProjectCapability } from "../CapabilityScaffolder.js";
import { handoffCoBunBrowser, updateBrowserChat } from "../browser/CoBunBrowserTools.js";
import { WebUiComparison } from "./WebUiComparison.js";
import { inspectSchedules } from "./WebUiInspections.js";
import type { WebUiOptions, WebUiProjectAction } from "./WebUiContracts.js";
import type { WebUiEventStream } from "./WebUiEventStream.js";
import { readJsonBody, sendJson } from "./WebUiHttp.js";
import { archiveBlocksRequest } from "./WebUiProjectState.js";
import { handleWebUiProviderAuthRequest } from "./WebUiProviderRoute.js";
import {
  CapabilityCreateSchema,
  MaintenanceSchema,
  ProjectActionSchema,
  ReviewActionSchema,
  FileSelectionSchema,
  EditMemorySchema,
  SessionActionSchema,
  SettingsPatchSchema,
} from "./WebUiRequestSchemas.js";
import {
  safeWebErrorMessage,
  sanitizeActionResult,
  sanitizeProjectActionResult,
  webRequestErrorStatus,
} from "./WebUiSecurity.js";
import { missingWorkflowSkills } from "./WebUiWorkflowDependencies.js";

interface WorkspaceActionHost {
  ownsTurn(): boolean;
  events: WebUiEventStream;
  isCurrent(options: WebUiOptions): boolean;
  hasActiveTurn(): boolean;
  getUrl(): string;
  invalidateCompletions(): void;
}

/** Coordinates local workspace changes with turn admission across all tabs of this host. */
export class WebUiWorkspaceActions {
  private pending?: WorkspaceActionRoute;
  readonly comparison = new WebUiComparison();

  public constructor(private readonly host: WorkspaceActionHost) {}

  public get busyReason(): string | undefined {
    if (this.comparison.active)
      return "Wait for the comparison to finish or stop it in Task Center.";
    if (this.pending === "changeProject") return "Another project action is already in progress.";
    if (this.pending) return "A workspace change is already in progress.";
  }

  /** Admit mutations after reading the body and hold ownership until their callbacks settle. */
  public async handle(
    route: WorkspaceActionRoute,
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    const scope = this.host.events.scopeId;
    const expected = req.headers["x-cobun-workspace-scope"] ?? scope;
    const conflict = (message: string) => sendJson(res, 409, { ok: false, message });
    try {
      const body = await readJsonBody(req);
      if (!this.host.isCurrent(options) || expected !== scope || this.host.events.scopeId !== scope)
        return conflict("The active workspace or chat changed. Refresh before trying again.");
      if (archiveBlocksRequest(route, options))
        return conflict("Restore the archived project before changing its chats.");
      if (route === "comparison") {
        if (req.headers["x-cobun-workspace-scope"] !== scope || options.channel?.detached)
          return conflict("The workspace changed.");
        const result = this.comparison.handle(
          options,
          body,
          scope,
          this.host.hasActiveTurn() || !!this.pending,
        );
        return sendJson(res, 200, { ok: true, ...result });
      }
      const project = route === "changeProject" ? ProjectActionSchema.parse(body) : undefined;
      if (project?.action === "layout") {
        if (project.sidebarOrder) await saveSidebarOrder(project.sidebarOrder);
        else await persistUiLayoutPatch(project);
        return sendJson(res, 200, { ok: true });
      }
      if (project?.action === "inspect-move") {
        if (
          options.channel?.detached || options.allowProjects === false
          || (options.workspaceMode === "chat"
            && options.loop?.getSessionId?.() !== project.sessionId)
        ) {
          return conflict("This conversation cannot be moved.");
        }
        const store = options.cwd === defaultTaskDirectory()
          ? standaloneTaskStore(options.config.session.path)
          : new SessionStore(options.cwd, options.config.session.path);
        if (!store) return conflict("This workspace is unavailable.");
        const { files, revision, limited } = await inspectSessionMoveArtifacts({
          store,
          sessionId: project.sessionId,
          confirmed: options.loop?.getSessionId?.() === project.sessionId
            ? options.loop.getTaskDelivery?.()?.confirmed
            : undefined,
          cwd: options.cwd,
          workspaceMode: options.workspaceMode === "chat" ? "chat" : "task",
          protectedPaths: options.config.permissions.protectedPaths,
        });
        if (
          !this.host.isCurrent(options) || options.channel?.detached
          || this.host.events.scopeId !== scope
        )
          return conflict("The workspace changed.");
        return sendJson(res, 200, { ok: true, files, revision, limited });
      }
      const navigation = project && (project.action === "pick"
        || ((project.action === "open" || project.action === "create") && !project.move));
      if (
        options.channel?.detached || (this.host.hasActiveTurn()
          && !(navigation && options.channel && this.host.ownsTurn()))
      )
        return conflict("Wait for the active task to finish before changing the workspace.");
      if (this.busyReason) return conflict(this.busyReason);
      const hostUrl = this.host.getUrl();
      // Reading a remote catalog must not block starting a turn or selecting a cached model.
      if (route === "refreshCatalog") {
        const { provider } = z.object({ provider: z.string().min(1).max(256) }).strict().parse(
          body,
        );
        const changed = await options.refreshCatalog?.(provider);
        return sendJson(res, 200, { ok: true, changed: Boolean(changed) });
      }
      this.pending = route;
      try {
        if (project) return await this.changeProject(project, req, res, options, hostUrl);
        switch (route) {
          case "saveSettings": {
            if (!options.updateSettings) return conflict("Settings bridge is not available.");
            const patch = SettingsPatchSchema.parse(body);
            const sessionId = patch.sessionId;
            if (sessionId && sessionId !== options.loop?.getSessionId?.())
              return conflict("The active session changed. Refresh and try again.");
            delete patch.sessionId;
            delete patch.fullAccessConfirmed;
            const mediaKey = patch.imageModel !== undefined
              ? "imageModel"
              : patch.videoModel !== undefined
              ? "videoModel"
              : undefined;
            if (mediaKey) {
              const choice = patch[mediaKey] ?? null;
              const profiles = new ProviderProfileStore();
              const kind = mediaKey === "imageModel" ? "image" : "video";
              if (
                choice
                && (!listWebUiProviderProfiles(options.config).some(item =>
                  item.id === choice.provider && item.hasKey
                )
                  || !mediaModelOptions(options.config, profiles.read())[kind].some(item =>
                    item.provider === choice.provider && item.model === choice.model
                  ))
              )
                return conflict("Choose an available generation model for this API.");
              if (sessionId) {
                if (!options.loop?.setSessionMedia?.(sessionId, mediaKey, choice ?? undefined))
                  return conflict("The active session changed. Refresh and try again.");
              } else
                await retryLocalStateWrite(() => profiles.setConversationModel(mediaKey, choice));
              return sendJson(res, 200, { ok: true });
            }
            const result = await options.updateSettings(patch);
            if (result.ok) await rememberConversationModel(options.config, patch);
            return sendJson(res, result.ok ? 200 : 400, sanitizeActionResult(result));
          }
          case "reviewSelection": {
            const action = FileSelectionSchema.parse(body);
            const loop = options.loop;
            if (
              options.workspaceMode !== "task" || !loop?.reviewFileSelection
              || loop.getSessionId?.() !== action.sessionId
              || req.headers["x-cobun-workspace-scope"] !== scope
            )
              return conflict("The workspace changed.");
            const selection = await loop.reviewFileSelection(action);
            if (!selection)
              return conflict("No matching verified edit. Refresh and check the file.");
            return sendJson(res, 200, { ok: true, ...selection });
          }
          case "editMemory": {
            const action = EditMemorySchema.parse(body);
            const loop = options.loop;
            if (
              options.workspaceMode !== "task" || !loop?.editProjectMemory
              || loop.getSessionId?.() !== action.sessionId
              || req.headers["x-cobun-workspace-scope"] !== scope
            )
              return conflict("The workspace changed.");
            if (!loop.editProjectMemory(action.id, action.text, action.expected))
              return conflict("Memory changed or duplicate. Refresh before editing.");
            return sendJson(res, 200, { ok: true });
          }
          case "inspections": {
            if (
              options.workspaceMode !== "task" || req.headers["x-cobun-workspace-scope"] !== scope
            )
              return conflict("The workspace changed.");
            return sendJson(res, 200, inspectSchedules(options, body));
          }
          case "maintainRuntime": {
            if (!options.maintainRuntime || options.workspaceMode !== "task")
              return conflict("Runtime actions are unavailable here.");
            const action = MaintenanceSchema.parse(body);
            if (action.sessionId !== options.loop?.getSessionId?.())
              return conflict("The active session changed. Refresh and try again.");
            const turns = new TurnReceiptStore(
              options.cwd,
              options.config.session.path,
              action.sessionId,
            );
            const release = turns.tryReserveMaintenance();
            if (!release)
              return conflict("Wait for the active task to finish.");
            try {
              const result = await options.maintainRuntime(action);
              return sendJson(
                res,
                result.ok ? 200 : 409,
                result.ok ? result : sanitizeActionResult(result),
              );
            } finally {
              release();
              // Discovery or compaction may have committed before a later hook failed.
              this.host.events.broadcast({
                kind: "sessions_changed",
                mcpChanged: action.action === "refresh-mcp",
              });
            }
          }
          case "review": {
            if (!options.updateReview) return conflict("Change review actions are not available.");
            const result = await options.updateReview(ReviewActionSchema.parse(body));
            return sendJson(res, result.ok ? 200 : 409, sanitizeActionResult(result));
          }
          case "changeSession": {
            if (!options.updateSession) return conflict("Session navigation is not available.");
            const action = SessionActionSchema.parse(body);
            if (
              action.action === "fork" && action.beforeCompaction
              && (!action.sessionId || action.sessionId !== options.loop?.getSessionId?.()
                || action.upToMessageIndex !== undefined || !options.loop?.hasCompactionCopy?.())
            ) return conflict("The original conversation changed.");
            if (
              "sessionId" in action && action.sessionId
              && options.channel?.sessions.includes(action.sessionId)
            )
              return conflict("This conversation is running in the background.");
            const result = await options.updateSession(action);
            if (result.ok) {
              await updateBrowserChat(hostUrl, options);
              this.host.events.broadcast({ kind: "sessions_changed" });
            }
            return sendJson(res, result.ok ? 200 : 409, sanitizeActionResult(result));
          }
          case "manageProvider":
            return await handleWebUiProviderAuthRequest(body, res, options);
          case "createCapability":
            if (options.workspaceMode === "chat")
              return conflict("Project capabilities are configured in Task.");
            return await this.createCapability(body, res, options);
        }
      } finally {
        this.pending = undefined;
      }
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private async changeProject(
    action: Exclude<WebUiProjectAction, { action: "layout" | "inspect-move" }>,
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
    hostUrl: string,
  ) {
    if (
      "projectId" in action
      && (action.action === "archive" || action.action === "remove" || action.action === "delete")
    ) {
      const project = options.getProjects?.().find(entry => entry.id === action.projectId);
      if (project && options.channel?.runningIn(project.path))
        return sendJson(res, 409, {
          ok: false,
          message: "This project has a running conversation.",
        });
    }
    const affected = "projectId" in action && "sessionId" in action
      ? action.sessionId
      : "move" in action
      ? action.move?.sessionId
      : undefined;
    if (affected && options.channel?.sessions.includes(affected))
      return sendJson(res, 409, {
        ok: false,
        message: "This conversation is running in the background.",
      });
    if (action.action === "mode") {
      if (!options.switchWorkspaceMode)
        return sendJson(res, 409, { ok: false, message: "In-place mode switch is not available." });
      const result = await options.switchWorkspaceMode(action.mode);
      if (result.ok) this.host.events.broadcast({ kind: "sessions_changed" });
      return sendJson(res, result.ok ? 200 : 409, {
        ok: result.ok,
        inPlace: true,
        ...(result.message ? { message: safeWebErrorMessage(result.message) } : {}),
      });
    }
    if (action.action === "open" || action.action === "create") {
      const promotion = action.move && options.workspaceMode === "chat"
        && options.allowProjects !== false
        && isChatPromotion(action, options.loop?.getSessionId?.());
      if (
        (action.move && !promotion
          && (options.workspaceMode !== "task" || action.sessionId || action.newSession))
        || (action.newSession && action.sessionId)
      ) {
        return sendJson(res, 400, { ok: false, message: "Invalid conversation destination." });
      }
    }
    if (!options.openProject)
      return sendJson(res, 409, { ok: false, message: "Project launcher is not available." });
    if ((action.action === "open" || action.action === "create") && action.layout) {
      await persistUiLayoutPatch(action.layout, true);
      if (res.destroyed) return;
      if (!this.host.isCurrent(options) || options.channel?.detached)
        return sendJson(res, 409, { ok: false, message: "The workspace changed." });
    }
    const launching = action.action === "open" || action.action === "create";
    const result = sanitizeProjectActionResult(
      options.channel
        ? await options.openProject(action, options.channel.navigationFor(req))
        : await options.openProject(action),
    );
    if (result.ok) {
      await handoffCoBunBrowser(req, res, hostUrl, result.url).catch(() => {});
    }
    if (
      result.ok && result.url && (action.action === "open" || action.action === "create")
      && options.onProjectHandoff
    ) {
      res.once("finish", options.onProjectHandoff);
    }
    if (result.ok && "projectId" in action)
      this.host.events.broadcast({ kind: "sessions_changed" });
    sendJson(res, result.ok ? (launching ? 202 : 200) : 409, result);
  }

  private async createCapability(body: unknown, res: ServerResponse, options: WebUiOptions) {
    const request = CapabilityCreateSchema.parse(body);
    if (
      request.kind === "skill"
      && !isSkillScopeDiscoverable(
        options.cwd,
        options.config.skills.directories,
        request.scope ?? "local",
      )
    ) {
      const directory = request.scope === "versioned" ? ".agents/skills" : ".cobun/skills";
      sendJson(res, 400, {
        ok: false,
        message:
          `The selected Skill storage is not discoverable. Add "${directory}" to skills.directories first.`,
      });
      return;
    }
    if (request.kind === "workflow") {
      const missingSkills = await missingWorkflowSkills(options, request);
      if (missingSkills.length > 0) {
        sendJson(res, 400, {
          ok: false,
          message: `Unknown Skill${missingSkills.length === 1 ? "" : "s"}: ${
            missingSkills.join(", ")
          }`,
        });
        return;
      }
    }
    const created = await createProjectCapability(options.cwd, request);
    this.host.invalidateCompletions();
    options.invalidateSkills?.();
    sendJson(res, 201, { ok: true, capability: created });
  }
}

function isSkillScopeDiscoverable(
  cwd: string,
  configuredDirectories: string[],
  scope: "local" | "versioned",
): boolean {
  const target = resolve(
    cwd,
    scope === "versioned" ? ".agents/skills" : ".cobun/skills",
  );
  return resolveSkillDirectories(cwd, configuredDirectories).some((root) => {
    const pathFromRoot = relative(root, target);
    return (
      pathFromRoot === ""
      || (!pathFromRoot.startsWith("..") && !isAbsolute(pathFromRoot))
    );
  });
}
