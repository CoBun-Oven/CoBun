import { ConfigSchema } from "@cobun-oven/config";
import type { LocalRuntimeState } from "../LocalRuntimeState.js";
import type { AgentLoop } from "@cobun-oven/core";
import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { launchWorkspaceWebUi } from "./WebUiLauncher.js";

function fakeLoop(): AgentLoop {
  return {
    exportSessionTrace: vi.fn(),
    invalidateSkillsCache: vi.fn(),
  } as unknown as AgentLoop;
}

describe("WebUiLauncher", () => {
  it("persists preferred ports, notifies IPC, and opens browsers only when requested", async () => {
    let state: LocalRuntimeState = {};
    const ipcMessages: Array<{ type: string; url: string }> = [];
    const notices: string[] = [];
    const outputs: string[] = [];
    const openBrowser = vi.fn(async () => undefined);
    const openDefault = vi.fn(async () => true);
    const refreshModels = vi.fn();

    await launchWorkspaceWebUi({
      cwd: "/tmp/demo-project",
      config: ConfigSchema.parse({ language: "en" }),
      loop: fakeLoop(),
      rawArgs: "--no-open --port 19123",
      env: {},
      connected: true,
      sendIpc: (msg) => ipcMessages.push(msg),
      readyMessageType: "cobun-webui-ready",
      getLocalState: () => state,
      saveLocalState: (next) => {
        state = { ...state, ...next };
      },
      openProjectHandler: vi.fn(async () => ({ ok: true })),
      createChatOptions: vi.fn() as never,
      taskHandlers: {
        submitPrompt: vi.fn(async () => ({ ok: true })),
        updateInputQueue: vi.fn(async () => ({ ok: true })),
        startTask: vi.fn(async () => ({ ok: true })),
        cancelPrompt: vi.fn(async () => ({ ok: true })),
        updateSettings: vi.fn(async () => ({ ok: true })),
        activateProvider: vi.fn(async () => ({ ok: true })),
        updateSession: vi.fn(async () => ({ ok: true })),
        updateReview: vi.fn(async () => ({ ok: true })),
        controlAgent: vi.fn(async () => ({ ok: true })),
        getPendingApproval: () => undefined,
        respondToApproval: vi.fn(),
      },
      refreshProviderModels: refreshModels,
      showNotice: (notice) => notices.push(notice.actionLink.url),
      printOutput: (line) => outputs.push(line),
      startServer: vi.fn(async () => ({
        url: "http://127.0.0.1:19123/",
        port: 19123,
        close: vi.fn(async () => undefined),
        openBrowser,
      })),
      openDefaultBrowser: openDefault,
    });

    expect(state.webUiPort).toBe(19123);
    expect(state.webUiPorts).toContain(19123);
    expect(ipcMessages).toEqual([{ type: "cobun-webui-ready", url: "http://127.0.0.1:19123/" }]);
    expect(notices).toEqual(["http://127.0.0.1:19123/"]);
    expect(refreshModels).toHaveBeenCalledOnce();
    expect(openBrowser).not.toHaveBeenCalled();
    expect(openDefault).not.toHaveBeenCalled();
    expect(outputs).toEqual([]);
  });

  it("reports startup failures clearly without launching a browser", async () => {
    const outputs: string[] = [];
    const openDefault = vi.fn(async () => true);
    await launchWorkspaceWebUi({
      cwd: "/tmp/demo-project",
      config: ConfigSchema.parse({ language: "en" }),
      loop: fakeLoop(),
      rawArgs: "",
      env: {},
      connected: false,
      readyMessageType: "cobun-webui-ready",
      getLocalState: () => ({}),
      saveLocalState: vi.fn(),
      openProjectHandler: vi.fn(async () => ({ ok: true })),
      createChatOptions: vi.fn() as never,
      taskHandlers: {
        submitPrompt: vi.fn(async () => ({ ok: true })),
        updateInputQueue: vi.fn(async () => ({ ok: true })),
        startTask: vi.fn(async () => ({ ok: true })),
        cancelPrompt: vi.fn(async () => ({ ok: true })),
        updateSettings: vi.fn(async () => ({ ok: true })),
        activateProvider: vi.fn(async () => ({ ok: true })),
        updateSession: vi.fn(async () => ({ ok: true })),
        updateReview: vi.fn(async () => ({ ok: true })),
        controlAgent: vi.fn(async () => ({ ok: true })),
        getPendingApproval: () => undefined,
        respondToApproval: vi.fn(),
      },
      refreshProviderModels: vi.fn(),
      showNotice: vi.fn(),
      printOutput: (line) => outputs.push(line),
      startServer: vi.fn(async () => {
        throw new Error("EADDRINUSE");
      }),
      openDefaultBrowser: openDefault,
    });

    expect(outputs[0]).toContain("EADDRINUSE");
    expect(openDefault).not.toHaveBeenCalled();
  });
});
