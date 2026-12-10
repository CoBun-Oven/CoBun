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
  if (!isAbsolute(request.path)) {
    throw new ProjectLaunchError(
      "absolute_path_required",
      "Enter an absolute project folder path.",
    );
  }
  const requestedPath = resolve(request.path);
  rejectFilesystemRoot(requestedPath);
  const entryPoint = options.entryPoint || process.argv[1];
  if (!entryPoint) {
    throw new ProjectLaunchError(
      "entrypoint_unavailable",
      "CoBun CLI entry point is unavailable.",
    );
  }
  if (request.action === "create") {
    ensureProjectDirectory(requestedPath);
  } else {
    requireProjectDirectory(requestedPath);
  }

  const projectPath = realpathSync.native(requestedPath);
  rejectFilesystemRoot(projectPath);
  const launch = options.launch || spawn;
  let child: ReturnType<typeof spawn>;
  try {
    child = launch(
      options.executable || process.execPath,
      [entryPoint, "webui", "--cwd", projectPath],
      {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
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
        const url = parseReadyUrl(message);
        if (url) finish({ path: projectPath, url });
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
  getSessionId(): string;
  getSessions(): Array<{ id: string; archivedAt?: string }>;
  getHistory(): unknown[];
  resumeSession(sessionId: string): boolean;
  startNewSession?(providerId: string, model: string): string;
  deleteSession?(sessionId: string): void;
  setSessionArchived(sessionId: string, archived: boolean): boolean;
}

/** Archive, restore, or delete a chat, switching off the active chat cleanly when needed. */
export function applySessionLifecycleAction(
  loop: WebUiProjectLoopBridge,
  action: "archive" | "restore" | "delete",
  sessionId: string,
  providerId: string,
  model: string,
  onSwitched: (history: unknown[], nextId: string, provider: string, activeModel: string) => void,
): { ok: true; notice: string } | { ok: false; message: string } {
  if (action === "delete" && !loop.getSessions().some((entry) => entry.id === sessionId)) {
    return { ok: false, message: `Session not found: ${sessionId}` };
  }
  if (
    action !== "restore"
    && !switchAwayFromActiveSession(loop, sessionId, providerId, model, onSwitched)
  ) {
    return { ok: false, message: "The active session cannot be archived or deleted." };
  }
  if (action === "delete") {
    loop.deleteSession?.(sessionId);
    return { ok: true, notice: `✔ Deleted session: ${sessionId}` };
  }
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

function unpinRegisteredProjectChat(
  projectId: string,
  sessionId: string,
  registry: ProjectRegistry,
  context?: WebUiProjectActionContext,
): WebUiProjectActionResult {
  const project = registry.list({ includeArchived: true }).find((entry) => entry.id === projectId);
  if (!project) return { ok: false, message: "Project is no longer registered." };
  if (!project.available)
    return { ok: false, message: "Project directory is no longer available." };
  const store = new SessionStore(project.path, context?.sessionRootPath);
  const target = store.getSession(sessionId);
  if (!target) return { ok: false, message: "Chat no longer exists." };
  if (target.pinnedAt) {
    store.ownership.withSessionOwnership(target.id, () => {
      const current = store.getSession(target.id);
      if (current?.pinnedAt) store.updateSession({ ...current, pinnedAt: undefined });
    });
  }
  return { ok: true };
}

function deleteArchivedProject(
  projectId: string,
  registry: ProjectRegistry,
  context?: WebUiProjectActionContext,
): WebUiProjectActionResult {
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
      for (const session of ordered) {
        try {
          context.loop.deleteSession?.(session.id);
        } catch {
          // Ignore locked sibling chats.
        }
      }
      context.syncUi?.([]);
    } else {
      const store = new SessionStore(project.path, context?.sessionRootPath);
      for (const session of store.listSessions()) {
        try {
          store.deleteSession(session.id);
        } catch {
          // Ignore locked chats while clearing archived metadata.
        }
      }
    }
  }
  const ok = registry.remove(project.id);
  return ok ? { ok } : { ok, message: "Project is no longer registered." };
}

function deleteRegisteredProjectChat(
  projectId: string,
  sessionId: string,
  registry: ProjectRegistry,
  context?: WebUiProjectActionContext,
): WebUiProjectActionResult {
  const project = registry.list({ includeArchived: true }).find((entry) => entry.id === projectId);
  if (!project) return { ok: false, message: "Project is no longer registered." };
  if (!project.available) {
    return { ok: false, message: "Project directory is no longer available." };
  }
  if (context?.cwd && context.loop && sameProjectPath(project.path, context.cwd)) {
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
    context.loop.deleteSession?.(sessionId);
    context.syncUi?.(context.loop.getHistory());
    return { ok: true };
  }
  const store = new SessionStore(project.path, context?.sessionRootPath);
  if (!store.getSession(sessionId)) return { ok: false, message: "Chat no longer exists." };
  store.deleteSession(sessionId);
  return { ok: true };
}

export interface WebUiProjectActionContext {
  cwd?: string;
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
      session: { path: string };
      provider?: { default?: string };
      models?: { default?: string };
    };
    loop: WebUiProjectLoopBridge;
    tui: { loadHistory(history: never): void; syncFromLoop(loop: never): void };
  },
): (action: WebUiProjectAction) => Promise<WebUiProjectActionResult> {
  return (action) =>
    handleWebUiProjectAction(action, coordinator, undefined, {
      cwd: runtime.cwd,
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
  if (action.action === "mode" || action.action === "layout") {
    return {
      ok: false,
      message: "Mode and layout actions are handled by the active Web UI runtime.",
    };
  }
  const release = coordinator.acquire("web");
  if (!release)
    return {
      ok: false,
      message: "Wait for the active task before switching projects.",
    };
  try {
    if (action.action === "restore-chat") {
      return restoreArchivedProjectChat(action.projectId, action.sessionId, registry, context);
    }
    if (action.action === "unpin-chat") {
      return unpinRegisteredProjectChat(action.projectId, action.sessionId, registry, context);
    }
    if (action.action === "delete-chat") {
      return deleteRegisteredProjectChat(action.projectId, action.sessionId, registry, context);
    }
    if (action.action === "delete") {
      return deleteArchivedProject(action.projectId, registry, context);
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
    if (action.action === "open" && action.sessionId) {
      const registered = registry
        .list({ includeArchived: false })
        .find((entry) => entry.available && sameProjectPath(entry.path, action.path));
      if (registered) {
        const target = new SessionStore(registered.path, context?.sessionRootPath)
          .getSession(action.sessionId);
        if (target && !target.archivedAt) {
          writeLocalRuntimeState(registered.path, { lastSessionId: target.id });
        }
      }
    }
    const launched = await launchCoBunProject(action);
    return {
      ok: true,
      message: `Opening CoBun project: ${launched.path}`,
      url: launched.url,
    };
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
    release();
  }
}
