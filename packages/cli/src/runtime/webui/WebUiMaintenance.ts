import { createHash } from "node:crypto";
import type { AgentLoop } from "@cobun-oven/core";
import type { CoBunConfig } from "@cobun-oven/config";
import { redactAuditText } from "@cobun-oven/session";
import type { RunCoordinator } from "../RunCoordinator.js";
import type { MaintenanceAction } from "./WebUiRequestSchemas.js";

export type MaintenanceResult =
  | { ok: false; message: string }
  | { ok: true; registeredTools: number }
  | { ok: true; changed: boolean; beforeTokens: number; afterTokens: number };

type Loop =
  & Pick<
    AgentLoop,
    | "getSessionId"
    | "getHistoryRevision"
    | "listMcpHealth"
    | "refreshMcpCatalogs"
  >
  & {
    compactHistoryPublic(
      mode: "local",
    ): Promise<{ changed: boolean; beforeTokens: number; afterTokens: number }>;
  };

/** Bind confirmation to the exact session history the user saw. */
export function historyVersion(sessionId: string, revision: number | string | undefined) {
  if (!sessionId || revision === undefined) return undefined;
  return createHash("sha256").update(JSON.stringify([sessionId, revision])).digest("hex");
}

/** Admit only known profile-selected servers with unambiguous display names. */
export function canRefreshServer(
  config: CoBunConfig,
  name: string,
  health?: ReturnType<Loop["listMcpHealth"]>[number],
) {
  return config.tools.mcp.enabled && Object.hasOwn(config.mcpServers, name)
    && name.length > 0 && name.length <= 120 && redactAuditText(name) === name
    && !!health && health.status !== "refreshing"
    && (health.status !== "failed" || health.retryable === true);
}

/** Share the same runtime ownership as terminal commands and web turns. */
export async function maintainWebRuntime(
  runtime: {
    loop: Loop;
    config: CoBunConfig;
    runCoordinator: RunCoordinator;
    busy(): boolean;
    sync(): void;
  },
  action: MaintenanceAction,
): Promise<MaintenanceResult> {
  const { loop, config, runCoordinator } = runtime;
  const release = runCoordinator.acquire("web");
  const busy = { ok: false, message: "Wait for the active task to finish." } as const;
  if (!release) return busy;
  try {
    if (runtime.busy()) return busy;
    const sessionId = loop.getSessionId();
    if (action.sessionId !== sessionId)
      return { ok: false, message: "The active session changed. Refresh and try again." };
    if (action.action === "refresh-mcp") {
      const matches = (entry: { serverName: string }) => entry.serverName === action.server;
      if (!canRefreshServer(config, action.server, loop.listMcpHealth().find(matches)))
        return { ok: false, message: "This MCP server is unavailable for refresh." };
      const health = (await loop.refreshMcpCatalogs(action.server)).find(matches);
      if (!health?.connected || health.status !== "healthy")
        return { ok: false, message: "MCP refresh failed. Check the server status in settings." };
      return { ok: true, registeredTools: health.registeredTools };
    }
    if (action.revision !== historyVersion(sessionId, loop.getHistoryRevision()))
      return {
        ok: false,
        message: "History changed. Review the current messages before compacting.",
      };
    try {
      const { changed, beforeTokens, afterTokens } = await loop.compactHistoryPublic("local");
      return { ok: true, changed, beforeTokens, afterTokens };
    } finally {
      runtime.sync();
    }
  } finally {
    release();
  }
}
