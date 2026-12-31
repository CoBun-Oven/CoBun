import { transferOutputs } from "./ConversationOutputTransfer.js";
import type { Navigate } from "./desktop/WorkspaceChannel.js";
import type { CoBunLanguage } from "@cobun-oven/config";
import { REQUEST_CONVERSATION, type ConversationTransfer } from "./ProjectConversation.js";
import { copySessionMoveArtifacts, inspectSessionMoveArtifacts } from "./ConversationArtifacts.js";
import {
  chatDirectory,
  defaultTaskDirectory,
  STANDALONE_TASKS_ID,
  standaloneTaskStore,
} from "./ChatWorkspace.js";
import { ProjectRegistry, SessionStore } from "@cobun-oven/session";
import type { RunCoordinator } from "./RunCoordinator.js";
import { selectCoBunProjectFolder } from "./ProjectFolderPicker.js";
import { spawn } from "child_process";
import { existsSync, mkdirSync, realpathSync, statSync } from "fs";
import { dirname, isAbsolute, parse, resolve } from "path";
import type {
  WebUiProjectAction,
  WebUiProjectActionResult,
  WebUiProjectErrorCode,
} from "./webui/WebUiContracts.js";
import { HIDDEN_CHILD_PROCESS_OPTIONS } from "@cobun-oven/shared";
import { projectPathKey, sanitizeLocalWebUiUrl } from "../workspace-protocol/ProjectHandoff.js";
import { writeLocalRuntimeState } from "./LocalRuntimeState.js";

export interface ProjectLaunchOptions {
  entryPoint?: string;
  executable?: string;
  launch?: typeof spawn;
  startupTimeoutMs?: number;
  onReady?: () => void;
  restartMode?: "chat" | "task";
  language?: CoBunLanguage;
  transfer?: ConversationTransfer;
  navigate?: Navigate;
}

export const PROJECT_WEB_UI_READY_MESSAGE = "cobun-webui-ready";

export interface ProjectLaunchResult {
  path: string;
  url: string;
}

/** A bounded, machine-readable project launch failure. */
export class ProjectLaunchError extends Error {
  public readonly name = "ProjectLaunchError";

  public constructor(
    public readonly code: WebUiProjectErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Validate a requested project directory and launch an isolated CoBun WebUI. */
export async function launchCoBunProject(
  request: Extract<WebUiProjectAction, { action: "open" | "create" }>,
  options: ProjectLaunchOptions = {},
): Promise<ProjectLaunchResult> {
  const projectPath = resolveProjectDirectory(request);
  const entryPoint = options.entryPoint || process.argv[1];
  if (!entryPoint)
    throw new ProjectLaunchError("entrypoint_unavailable", "CoBun CLI entry point is unavailable.");
  const launch = options.launch || spawn;
  let child: ReturnType<typeof spawn>;
  try {
    child = launch(
      options.executable || process.execPath,
      [
        entryPoint,
        "webui",
        ...(options.restartMode === "chat" ? ["--chat"] : ["--cwd", projectPath]),
        ...(options.restartMode ? ["--port", "0"] : []),
      ],
      {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        env: {
          ...process.env,
          ...(options.executable && process.platform === "win32"
            ? { PATH: dirname(options.executable) + ";" + (process.env.PATH ?? "") }
            : {}),
          COBUN_HANDOFF_SESSION: request.sessionId,
          COBUN_HANDOFF_LANGUAGE: options.language,
          COBUN_HANDOFF_INTENT: options.transfer ? "move" : request.newSession ? "new" : undefined,
        },
        cwd: projectPath,
        detached: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
  } catch (error: unknown) {
    throw new ProjectLaunchError(
      "launch_failed",
      "CoBun project could not be started.",
      { cause: error },
    );
  }
  return await new Promise<ProjectLaunchResult>(
    (resolveLaunch, rejectLaunch) => {
      let settled = false;
      const finish = (
        result: ProjectLaunchResult | undefined,
        error?: Error,
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        child.removeListener("message", onMessage);
        child.removeListener("error", onError);
        child.removeListener("exit", onExit);
        if (child.connected) {
          try {
            child.disconnect();
          } catch {
            // The child may close its IPC channel while startup settles.
          }
        }
        child.unref();
        if (result) resolveLaunch(result);
        else
          rejectLaunch(
            error || new Error("CoBun Web UI could not be started."),
          );
      };
      const onMessage = (message: unknown) => {
        if (options.transfer && typeof message === "object" && message !== null) {
          if ("type" in message && message.type === REQUEST_CONVERSATION) {
            child.send(options.transfer, error => {
              if (error) finish(undefined, error);
            });
            return;
          }
          if (!("movedFrom" in message) || message.movedFrom !== options.transfer.session.id)
            return;
        }
        const url = parseReadyUrl(message);
        if (!url || settled) return;
        const activate = (error?: Error | null) => {
          if (settled) return;
          try {
            if (error) throw error;
            options.onReady?.();
            finish({ path: projectPath, url });
          } catch {
            child.kill();
            finish(undefined, new Error("Could not activate the new workspace."));
          }
        };
        activate();
      };
      const onError = (error: Error) =>
        finish(
          undefined,
          new ProjectLaunchError(
            "launch_failed",
            `CoBun project could not be opened: ${error.message}`,
            { cause: error },
          ),
        );
      const onExit = (code: number | null) =>
        finish(
          undefined,
          new ProjectLaunchError(
            "startup_failed",
            `CoBun project exited before its Web UI was ready${
              code === null ? "." : ` (code ${code}).`
            }`,
          ),
        );
      const timeout = setTimeout(
        () => {
          child.kill();
          finish(
            undefined,
            new ProjectLaunchError(
              "startup_timeout",
              "Timed out while starting the CoBun project.",
            ),
          );
        },
        Math.max(1_000, options.startupTimeoutMs ?? 15_000),
      );
      timeout.unref();
      child.on("message", onMessage);
      child.once("error", onError);
      child.once("exit", onExit);
    },
  );
}

function parseReadyUrl(message: unknown): string | undefined {
  if (
    typeof message !== "object"
    || message === null
    || !("type" in message)
    || !("url" in message)
    || message.type !== PROJECT_WEB_UI_READY_MESSAGE
    || typeof message.url !== "string"
  ) {
    return undefined;
  }
  return sanitizeLocalWebUiUrl(message.url);
}

function ensureProjectDirectory(projectPath: string): void {
  if (existsSync(projectPath)) {
    requireProjectDirectory(projectPath);
    return;
  }
  const parentPath = dirname(projectPath);
  if (!existsSync(parentPath)) {
    throw new ProjectLaunchError(
      "parent_missing",
      "The parent folder does not exist. Choose an existing location first.",
    );
  }
  if (!statSync(parentPath).isDirectory()) {
    throw new ProjectLaunchError(
      "parent_not_directory",
      "The project parent path must be a directory.",
    );
  }
  try {
    mkdirSync(projectPath);
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === "EEXIST") {
      requireProjectDirectory(projectPath);
      return;
    }
    throw new ProjectLaunchError(
      "create_failed",
      "CoBun could not create the project folder.",
      { cause: error },
    );
  }
}

function requireProjectDirectory(projectPath: string): void {
  if (!existsSync(projectPath)) {
    throw new ProjectLaunchError(
      "project_missing",
      "Project folder does not exist.",
    );
  }
  if (!statSync(projectPath).isDirectory()) {
    throw new ProjectLaunchError(
      "project_not_directory",
      "Project path must point to a directory.",
    );
  }
}

function rejectFilesystemRoot(projectPath: string): void {
  const normalized = resolve(projectPath);
  if (normalized === parse(normalized).root) {
    throw new ProjectLaunchError(
      "filesystem_root",
      "A filesystem root cannot be opened as an CoBun project.",
    );
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}

export interface WebUiProjectLoopBridge {
  getTaskDelivery?: () => { confirmed: string[] } | undefined;
  getSessionReview?: () => { checkpoints: { toolCallId: string; files: string[] }[] };
  sessionManager?: {
    getSessionStore():
      & Pick<
        SessionStore,
        | "getSession"
        | "getToolCalls"
        | "getFileChanges"
        | "getEvents"
        | "getAgentInputQueue"
        | "recoverStreamingReply"
        | "getHistory"
      >
      & {
        ownership: Pick<SessionStore["ownership"], "retainSession">;
      };
  };
  getSessionId(): string;
  getSessions(): Array<{ id: string; archivedAt?: string }>;
  getHistory(): unknown[];
  resumeSession(sessionId: string): boolean;
  startNewSession?(providerId: string, model: string): string;
  deleteSession?(sessionId: string): void | Promise<void>;
  setSessionArchived(sessionId: string, archived: boolean): boolean;
}

/** Archive, restore, or delete a chat, switching off the active chat cleanly when needed. */
export async function applySessionLifecycleAction(
  loop: WebUiProjectLoopBridge,
  action: "archive" | "restore" | "delete",
  sessionId: string,
  providerId: string,
  model: string,
  onSwitched: (history: unknown[], nextId: string, provider: string, activeModel: string) => void,
): Promise<{ ok: true; notice: string } | { ok: false; message: string }> {
  if (action === "delete") {
    if (!loop.deleteSession) return { ok: false, message: "Chat deletion is unavailable." };
    if (!loop.getSessions().some((entry) => entry.id === sessionId))
      return { ok: false, message: `Session not found: ${sessionId}` };
    if (!switchAwayFromActiveSession(loop, sessionId, providerId, model, onSwitched))
      return { ok: false, message: "The active session cannot be deleted." };
    await loop.deleteSession(sessionId);
    return { ok: true, notice: `✔ Deleted session: ${sessionId}` };
  }
  if (
    action === "archive"
    && !switchAwayFromActiveSession(loop, sessionId, providerId, model, onSwitched)
  )
    return { ok: false, message: "The active session cannot be archived." };
  const archived = action === "archive";
  if (!loop.setSessionArchived(sessionId, archived)) {
    return { ok: false, message: `Session not found: ${sessionId}` };
  }
  return { ok: true, notice: `✔ ${archived ? "Archived" : "Restored"} session: ${sessionId}` };
}

/** Switch an active workspace loop onto another unarchived chat (or a new one) before archiving/deleting it. */
export function switchAwayFromActiveSession(
  loop: WebUiProjectLoopBridge,
  removingId: string,
  providerId: string,
  model: string,
  onSwitched: (history: unknown[], nextId: string, provider: string, activeModel: string) => void,
): boolean {
  if (loop.getSessionId() !== removingId) return true;
  const next = loop.getSessions().find((entry) => entry.id !== removingId && !entry.archivedAt);
  let nextId = next?.id;
  if (nextId) {
    if (!loop.resumeSession(nextId)) return false;
  } else if (loop.startNewSession) {
    nextId = loop.startNewSession(providerId, model);
  } else {
    return false;
  }
  onSwitched(loop.getHistory(), nextId, providerId, model);
  return true;
}

function setPreviewChatPin(
  projectId: string,
  sessionId: string,
  pinned: boolean,
  registry: ProjectRegistry,
  context?: WebUiProjectActionContext,
): WebUiProjectActionResult {
  const standalone = projectId === STANDALONE_TASKS_ID;
  const path = standalone ? defaultTaskDirectory() : registry.list({ includeArchived: false })
    .find(entry => entry.id === projectId && entry.available)?.path;
  if (
    !path || (context?.cwd && sameProjectPath(context.cwd, path)) || (standalone && !context?.cwd)
  )
    return { ok: false, message: "This project is unavailable." };
  const store = standalone
    ? standaloneTaskStore(context?.sessionRootPath)
    : new SessionStore(path, context?.sessionRootPath);
  if (!store) return { ok: false, message: "This conversation is unavailable." };
  return store.ownership.withSessionOwnership(sessionId, () => {
    const chat = store.getSession(sessionId);
    if (!chat || chat.archivedAt || !sameProjectPath(chat.cwd, path))
      return { ok: false, message: "This conversation is unavailable." };
    if (Boolean(chat.pinnedAt) === pinned) return { ok: true };
    return {
      ok: Boolean(
        store.updateMetadata(sessionId, {
          pinnedAt: pinned ? new Date().toISOString() : undefined,
        }),
      ),
    };
  });
}

async function deleteArchivedProject(
  projectId: string,
  registry: ProjectRegistry,
  context?: WebUiProjectActionContext,
): Promise<WebUiProjectActionResult> {
  const project = registry.list({ includeArchived: true }).find((entry) => entry.id === projectId);
  if (!project) return { ok: false, message: "Project is no longer registered." };
  if (project.available) {
    if (context?.cwd && context.loop && sameProjectPath(project.path, context.cwd)) {
      const sessions = context.loop.getSessions();
      const activeId = context.loop.getSessionId();
      const ordered = [
        ...sessions.filter((session) => session.id !== activeId),
        ...sessions.filter((session) => session.id === activeId),
      ];
      if (!context.loop.deleteSession && ordered.length)
        return { ok: false, message: "Chat deletion is unavailable." };
      for (const session of ordered) {
        try {
          await context.loop.deleteSession?.(session.id);
        } catch {
          return {
            ok: false,
            message: "A chat could not be deleted. The project remains registered.",
          };
        }
      }
      context.syncUi?.([]);
    } else {
      const store = new SessionStore(project.path, context?.sessionRootPath);
      for (const session of store.listSessions()) {
        try {
          store.deleteSession(session.id);
        } catch {
          return {
            ok: false,
            message: "A chat could not be deleted. The project remains registered.",
          };
        }
      }
    }
  }
  const ok = registry.remove(project.id);
  return ok ? { ok } : { ok, message: "Project is no longer registered." };
}

async function deleteRegisteredProjectChat(
  projectId: string,
  sessionId: string,
  registry: ProjectRegistry,
  context?: WebUiProjectActionContext,
): Promise<WebUiProjectActionResult> {
  const project = registry.list({ includeArchived: true }).find((entry) => entry.id === projectId);
  if (!project) return { ok: false, message: "Project is no longer registered." };
  if (!project.available) {
    return { ok: false, message: "Project directory is no longer available." };
  }
  if (context?.cwd && context.loop && sameProjectPath(project.path, context.cwd)) {
    if (!context.loop.deleteSession) return { ok: false, message: "Chat deletion is unavailable." };
    const sessions = context.loop.getSessions();
    if (!sessions.some((entry) => entry.id === sessionId)) {
      return { ok: false, message: "Chat no longer exists." };
    }
    if (context.loop.getSessionId() === sessionId) {
      if (project.archivedAt) {
        const sibling = sessions.find((entry) => entry.id !== sessionId);
        if (sibling) {
          context.loop.resumeSession(sibling.id);
        }
      } else {
        const next = sessions.find((entry) => entry.id !== sessionId && !entry.archivedAt);
        if (next) {
          context.loop.resumeSession(next.id);
        } else if (context.loop.startNewSession) {
          context.loop.startNewSession(
            context.defaultProvider || "deepseek",
            context.defaultModel || "deepseek-chat",
          );
        } else {
          return { ok: false, message: "The active chat cannot be deleted." };
        }
      }
    }
    await context.loop.deleteSession(sessionId);
    context.syncUi?.(context.loop.getHistory());
    return { ok: true };
  }
  const store = new SessionStore(project.path, context?.sessionRootPath);
  if (!store.getSession(sessionId)) return { ok: false, message: "Chat no longer exists." };
  store.deleteSession(sessionId);
  return { ok: true };
}

export interface WebUiProjectActionContext {
  navigate?: Navigate;
  language?: CoBunLanguage;
  cwd?: string;
  workspaceMode?: "chat" | "task";
  protectedPaths?: string[];
  sessionRootPath?: string;
  defaultProvider?: string;
  defaultModel?: string;
  loop?: WebUiProjectLoopBridge;
  syncUi?: (history?: unknown[]) => void;
}

function sameProjectPath(left: string, right: string): boolean {
  if (projectPathKey(left) === projectPathKey(right)) return true;
  try {
    return (
      projectPathKey(realpathSync.native(left)) === projectPathKey(realpathSync.native(right))
    );
  } catch {
    return false;
  }
}

function restoreArchivedProjectChat(
  projectId: string,
  sessionId: string,
  registry: ProjectRegistry,
  context?: WebUiProjectActionContext,
): WebUiProjectActionResult {
  const project = registry
    .list({ includeArchived: true })
    .find((entry) => entry.id === projectId);
  if (!project) return { ok: false, message: "Project is no longer registered." };
  if (!project.available) {
    return { ok: false, message: "Project directory is no longer available." };
  }
  if (context?.cwd && context.loop && sameProjectPath(project.path, context.cwd)) {
    const sessions = context.loop.getSessions();
    if (!sessions.some((entry) => entry.id === sessionId)) {
      return { ok: false, message: "Chat no longer exists." };
    }
    if (!context.loop.setSessionArchived(sessionId, false)) {
      return { ok: false, message: "Chat no longer exists." };
    }
    let switchedHistory: unknown[] | undefined;
    if (project.archivedAt) {
      if (context.loop.getSessionId() !== sessionId) {
        if (!context.loop.resumeSession(sessionId)) {
          return { ok: false, message: "Chat could not be restored." };
        }
        switchedHistory = context.loop.getHistory();
      }
      for (const other of sessions) {
        if (other.id === sessionId || other.archivedAt) continue;
        context.loop.setSessionArchived(other.id, true);
      }
      if (!registry.restore(project.id)) {
        return { ok: false, message: "Project is no longer registered." };
      }
    }
    context.syncUi?.(switchedHistory);
    return { ok: true };
  }
  const store = new SessionStore(project.path, context?.sessionRootPath);
  const target = store.getSession(sessionId);
  if (!target) return { ok: false, message: "Chat no longer exists." };
  if (project.archivedAt) {
    const archivedAt = project.archivedAt;
    for (const other of store.listSessions()) {
      if (other.id === target.id || other.archivedAt) continue;
      store.ownership.withSessionOwnership(other.id, () => {
        const current = store.getSession(other.id);
        if (current && !current.archivedAt) {
          store.updateSession({ ...current, archivedAt });
        }
      });
    }
  }
  if (target.archivedAt) {
    store.ownership.withSessionOwnership(target.id, () => {
      const current = store.getSession(target.id);
      if (current && current.archivedAt) {
        store.updateSession({ ...current, archivedAt: undefined });
      }
    });
  }
  if (project.archivedAt && !registry.restore(project.id)) {
    return { ok: false, message: "Project is no longer registered." };
  }
  return { ok: true };
}

/** Bind sidebar project actions to a live workspace loop and TUI. */
export function webUiProjectHandler(
  coordinator: RunCoordinator,
  runtime: {
    cwd: string;
    config: {
      language?: CoBunLanguage;
      session: { path: string };
      provider?: { default?: string };
      models?: { default?: string };
      permissions?: { protectedPaths?: string[] };
    };
    loop: WebUiProjectLoopBridge;
    tui: { loadHistory(history: never): void; syncFromLoop(loop: never): void };
  },
): (
  action: WebUiProjectAction,
  navigate?: Navigate,
) => Promise<WebUiProjectActionResult> {
  return (action, navigate) =>
    handleWebUiProjectAction(action, coordinator, undefined, {
      navigate,
      cwd: runtime.cwd,
      workspaceMode: "task",
      protectedPaths: runtime.config.permissions?.protectedPaths,
      language: runtime.config.language,
      sessionRootPath: runtime.config.session.path,
      defaultProvider: runtime.config.provider?.default,
      defaultModel: runtime.config.models?.default,
      loop: runtime.loop,
      syncUi: (history) => {
        if (history) runtime.tui.loadHistory(history as never);
        runtime.tui.syncFromLoop(runtime.loop as never);
      },
    });
}

/** Apply a sidebar project action while respecting terminal and browser turn ownership. */
export async function handleWebUiProjectAction(
  action: WebUiProjectAction,
  coordinator: RunCoordinator,
  registry = new ProjectRegistry(),
  context?: WebUiProjectActionContext,
): Promise<WebUiProjectActionResult> {
  if (action.action === "pick") {
    const path = await selectCoBunProjectFolder();
    return path
      ? { ok: true, path }
      : { ok: true, cancelled: true };
  }
  if (action.action === "mode" || action.action === "layout" || action.action === "inspect-move") {
    return {
      ok: false,
      message: "Mode and layout actions are handled by the active Web UI runtime.",
    };
  }
  const release = coordinator.acquire("web");
  // Managed navigation leaves the running loop attached to its own session.
  const isolated = (action.action === "open" || action.action === "create") && !action.move
    && context?.navigate && coordinator.isActive("web");
  if (!release && !isolated)
    return {
      ok: false,
      message: "Wait for the active task before switching projects.",
    };
  try {
    if (
      action.action === "rename-chat"
      || ((action.action === "restore-chat" || action.action === "delete-chat")
        && action.projectId === STANDALONE_TASKS_ID)
    ) {
      const store = standaloneTaskStore(context?.sessionRootPath);
      if (
        action.projectId !== STANDALONE_TASKS_ID || !store || !context?.cwd
        || sameProjectPath(context.cwd, defaultTaskDirectory())
      )
        return { ok: false, message: "This conversation is unavailable." };
      return store.ownership.withSessionOwnership(action.sessionId, () => {
        const chat = store.getSession(action.sessionId);
        if (!chat || !sameProjectPath(chat.cwd, defaultTaskDirectory()))
          return { ok: false, message: "This conversation is unavailable." };
        if (action.action === "rename-chat") {
          const title = action.title.trim();
          if (chat.archivedAt || !title || title.length > 120)
            return { ok: false, message: "Cannot rename this conversation." };
          return { ok: Boolean(store.updateMetadata(chat.id, { title })) };
        }
        if (!chat.archivedAt)
          return { ok: false, message: "This archived conversation is unavailable." };
        if (action.action === "delete-chat") store.deleteSession(chat.id);
        else store.updateSession({ ...chat, archivedAt: undefined });
        return { ok: true };
      });
    }
    if (action.action === "restore-chat") {
      return restoreArchivedProjectChat(action.projectId, action.sessionId, registry, context);
    }
    if (action.action === "pin-chat" || action.action === "unpin-chat") {
      return setPreviewChatPin(
        action.projectId,
        action.sessionId,
        action.action === "pin-chat",
        registry,
        context,
      );
    }
    if (action.action === "delete-chat") {
      return await deleteRegisteredProjectChat(
        action.projectId,
        action.sessionId,
        registry,
        context,
      );
    }
    if (action.action === "delete") {
      return await deleteArchivedProject(action.projectId, registry, context);
    }
    if ("projectId" in action) {
      const ok = action.action === "restore"
        ? registry.restore(action.projectId)
        : action.action === "pin"
        ? registry.pin(action.projectId)
        : action.action === "unpin"
        ? registry.unpin(action.projectId)
        : registry.archive(action.projectId);
      return ok ? { ok } : { ok, message: "Project is no longer registered." };
    }
    if (action.sessionId) {
      const standalone = action.path === defaultTaskDirectory();
      const allowed = standalone || sameProjectPath(action.path, chatDirectory())
        || (context?.cwd && sameProjectPath(action.path, context.cwd))
        || registry.list({ includeArchived: false }).some(entry =>
          entry.available && sameProjectPath(entry.path, action.path)
        );
      const store = !allowed ? undefined : standalone
        ? standaloneTaskStore(context?.sessionRootPath)
        : new SessionStore(action.path, context?.sessionRootPath);
      const target = store?.getSession(action.sessionId);
      if (
        action.action !== "open" || !target || target.archivedAt
        || !sameProjectPath(target.cwd, action.path)
      )
        return { ok: false, message: "This conversation is unavailable." };
    }
    if (action.move) {
      const loop = context?.loop;
      const store = loop?.sessionManager?.getSessionStore();
      const cwd = context?.cwd;
      const destination = action.path;
      const standalone = destination === defaultTaskDirectory();
      if (
        !loop || !store || !cwd || sameProjectPath(cwd, destination)
        || (!standalone
          && !registry.list({ includeArchived: false }).some(entry =>
            entry.available && entry.path === destination
            && realpathSync.native(destination) === destination
          ))
      ) return { ok: false, message: "Choose a different available project." };
      const { sessionId, draft, copyArtifacts } = action.move;
      const unlock = store.ownership.retainSession(sessionId);
      try {
        const session = store.getSession(sessionId);
        if (!session || session.archivedAt || !sameProjectPath(session.cwd, cwd))
          return { ok: false, message: "This conversation is unavailable." };
        if (store.getAgentInputQueue(sessionId)?.items.length)
          return { ok: false, message: "Finish queued messages before moving the conversation." };
        store.recoverStreamingReply(sessionId);
        let outputs: ConversationTransfer["outputs"];
        let copiedArtifacts = 0;
        let rollback: (() => Promise<void>) | undefined;
        if (copyArtifacts) {
          const inspected = await inspectSessionMoveArtifacts({
            store,
            sessionId,
            cwd,
            workspaceMode: context.workspaceMode ?? "task",
            confirmed: loop.getSessionId() === sessionId
              ? loop.getTaskDelivery?.()?.confirmed
              : undefined,
            checkpoints: loop.getSessionId() === sessionId
              ? loop.getSessionReview?.().checkpoints
              : undefined,
            protectedPaths: context.protectedPaths,
          });
          if (
            !inspected.root || !inspected.files.length
            || action.move.artifactRevision !== inspected.revision
          ) {
            return {
              ok: false,
              errorCode: "artifacts_changed",
              message: "Files changed. Review the files again.",
            };
          }
          const destinationRoot = resolveProjectDirectory({
            action: standalone ? "create" : "open",
            path: destination,
          });
          const result = await copySessionMoveArtifacts({
            sourceRoot: inspected.root,
            destinationRoot,
            relativePaths: inspected.files,
            versions: inspected.versions,
            linked: inspected.linked,
            protectedPaths: context.protectedPaths,
          });
          if (result.skipped || result.copied.length !== inspected.files.length) {
            await result.rollback();
            return {
              ok: false,
              errorCode: "artifact_copy_failed",
              message: "Could not copy all selected files.",
            };
          }
          try {
            outputs = transferOutputs(result.copied, inspected.outputs);
          } catch (error) {
            await result.rollback();
            throw error;
          }
          rollback = result.rollback;
          copiedArtifacts = result.copied.length;
        }
        let launched: WebUiProjectActionResult;
        try {
          launched = await openDestination(
            { action: standalone ? "create" : "open", path: destination },
            {
              language: context.language,
              navigate: context.navigate,
              transfer: {
                session,
                history: store.getHistory(sessionId),
                draft,
                ...(outputs ? { outputs } : {}),
              },
            },
          );
        } catch (error) {
          await rollback?.();
          throw error;
        }
        // Keep an archival recovery copy, and never retire the source until the target is ready.
        const archived = await applySessionLifecycleAction(
          loop,
          "archive",
          sessionId,
          context.defaultProvider || session.provider,
          context.defaultModel || session.model,
          (history, lastSessionId) => {
            writeLocalRuntimeState(cwd, { lastSessionId });
            context.syncUi?.(history);
          },
        ).catch(() => ({ ok: false }));
        // The destination already owns the imported chat. Retrying would duplicate it.
        return {
          ...launched,
          ...(!archived.ok ? { sourceArchiveFailed: true } : {}),
          ...(copiedArtifacts > 0 ? { copiedArtifacts } : {}),
        };
      } finally {
        unlock();
      }
    }
    const launched = await openDestination(action, {
      language: context?.language,
      navigate: context?.navigate,
    });
    return launched;
  } catch (error: unknown) {
    return {
      ok: false,
      ...(error instanceof ProjectLaunchError
        ? { errorCode: error.code }
        : {}),
      message: error instanceof Error
        ? error.message
        : "CoBun could not open the selected project.",
    };
  } finally {
    release?.();
  }
}

/** Validate and canonicalize destinations before either local routing or an independent launch. */
export function resolveProjectDirectory(
  request: Pick<Extract<WebUiProjectAction, { action: "open" | "create" }>, "action" | "path">,
) {
  if (!isAbsolute(request.path)) {
    throw new ProjectLaunchError(
      "absolute_path_required",
      "Enter an absolute project folder path.",
    );
  }
  const requestedPath = resolve(request.path);
  rejectFilesystemRoot(requestedPath);
  const defaultTask = requestedPath === defaultTaskDirectory();
  if (request.action === "create") {
    if (defaultTask) {
      mkdirSync(dirname(requestedPath), { recursive: true, mode: 0o700 });
    }
    ensureProjectDirectory(requestedPath);
  } else {
    requireProjectDirectory(requestedPath);
  }

  const projectPath = realpathSync.native(requestedPath);
  rejectFilesystemRoot(projectPath);
  if (defaultTask && projectPath !== requestedPath) {
    throw new ProjectLaunchError("create_failed", "The default task directory must not be a link.");
  }
  return projectPath;
}

async function openDestination(
  request: Extract<WebUiProjectAction, { action: "open" | "create" }>,
  options: ProjectLaunchOptions,
): Promise<WebUiProjectActionResult> {
  if (!options.navigate) {
    const launched = await launchCoBunProject(request, options);
    return { ok: true, url: launched.url, message: `Opening CoBun project: ${launched.path}` };
  }
  await options.navigate({
    path: resolveProjectDirectory(request),
    sessionId: request.sessionId,
    fresh: !!request.newSession,
    language: options.language ?? "en",
    transfer: options.transfer,
  });
  return { ok: true, inPlace: true };
}
