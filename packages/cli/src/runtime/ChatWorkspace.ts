import { SessionStore } from "@cobun-oven/session";
import { dataPath } from "@cobun-oven/shared";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { WebUiProjectAction } from "./webui/WebUiContracts.js";

/** Stable workspace for conversations that do not operate on a project. */
export function chatDirectory(): string {
  return process.env.COBUN_DESKTOP_CHAT_DIRECTORY || dataPath(homedir(), "chats");
}

/** Private working directory for Task runs outside a user-selected project. */
export function defaultTaskDirectory(): string {
  // Resolve the existing parent even before the first launch creates .cobun.
  // Never canonicalize the final child here. Launch must reject a replaced directory.
  const home = homedir();
  const root = dataPath(home);
  const parent = existsSync(root)
    ? realpathSync.native(root)
    : dataPath(existsSync(home) ? realpathSync.native(home) : home);
  return join(parent, "default-task");
}

/** A Chat promotion always continues the active conversation outside a project. */
export function isChatPromotion(action: WebUiProjectAction, activeId?: string): boolean {
  return action.action === "create" && !!activeId && action.move?.sessionId === activeId
    && !action.newSession && !action.sessionId && action.path === defaultTaskDirectory();
}

/** Reserved for standalone conversation actions. The private folder is never a registered project. */
export const STANDALONE_TASKS_ID = "standalone-tasks";

/** Access an existing private Task workspace without following a replacement symlink. */
export function standaloneTaskStore(sessionRootPath?: string): SessionStore | undefined {
  const path = defaultTaskDirectory();
  if (!existsSync(path) || realpathSync.native(path) !== path) return;
  return new SessionStore(path, sessionRootPath);
}
