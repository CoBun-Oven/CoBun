import { dataPath } from "@cobun-oven/shared";
import { homedir } from "node:os";

/** Stable workspace for conversations that do not operate on a project. */
export function chatDirectory(): string {
  return process.env.COBUN_DESKTOP_CHAT_DIRECTORY || dataPath(homedir(), "chats");
}
