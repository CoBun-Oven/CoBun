import { ConfigSchema } from "@cobun-oven/config";
import { expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { RunCoordinator } from "../RunCoordinator.js";
import { historyVersion, maintainWebRuntime } from "./WebUiMaintenance.js";

function fixture() {
  const healthy = {
    serverName: "docs",
    connected: true,
    status: "healthy" as const,
    registeredTools: 3,
    recoveryCount: 0,
  };
  return {
    loop: {
      getSessionId: () => "a",
      getHistoryRevision: () => "5",
      listMcpHealth: () => [{
        ...healthy,
        status: "failed" as const,
        connected: false,
        retryable: true,
      }],
      refreshMcpCatalogs: vi.fn(async () => [healthy]),
      compactHistoryPublic: vi.fn(async () => ({
        changed: true,
        beforeTokens: 80,
        afterTokens: 30,
      })),
    },
    config: ConfigSchema.parse({
      tools: { mcp: { enabled: true } },
      mcpServers: { docs: { command: "docs" }, unused: { command: "other" } },
    }),
    runCoordinator: new RunCoordinator(),
    busy: () => false,
    sync: vi.fn(),
  };
}

it("checks selection, configuration and terminal ownership before retrying MCP", async () => {
  const runtime = fixture();
  const refresh = (server: string) =>
    maintainWebRuntime(runtime, { action: "refresh-mcp", sessionId: "a", server });
  const release = runtime.runCoordinator.acquire("terminal");
  expect((await refresh("docs")).ok).toBe(false);
  expect(runtime.runCoordinator.isActive("terminal")).toBe(true);
  release?.();
  expect((await refresh("unused")).ok).toBe(false);
  runtime.config.tools.mcp.enabled = false;
  expect((await refresh("docs")).ok).toBe(false);
  runtime.config.tools.mcp.enabled = true;
  expect(await refresh("docs")).toEqual({ ok: true, registeredTools: 3 });
  expect(runtime.loop.refreshMcpCatalogs).toHaveBeenCalledOnce();
  expect(runtime.loop.refreshMcpCatalogs).toHaveBeenCalledWith("docs");
});

it("rejects stale compaction, syncs even after a hook error and releases ownership", async () => {
  const runtime = fixture();
  const compact = (revision: number, sessionId = "a") => maintainWebRuntime(runtime, {
    action: "compact-history",
    sessionId,
    revision: historyVersion(sessionId, String(revision))!,
  });
  expect((await compact(5, "b")).ok).toBe(false);
  expect((await compact(4)).ok).toBe(false);
  expect(runtime.loop.compactHistoryPublic).not.toHaveBeenCalled();
  runtime.loop.compactHistoryPublic.mockRejectedValueOnce(Error("hook"));
  await expect(compact(5)).rejects.toThrow("hook");
  expect(runtime.sync).toHaveBeenCalledOnce();
  expect(runtime.runCoordinator.isActive()).toBe(false);
  expect(await compact(5)).toEqual({ ok: true, changed: true, beforeTokens: 80, afterTokens: 30 });
  expect(runtime.loop.compactHistoryPublic).toHaveBeenCalledWith("local");
});
