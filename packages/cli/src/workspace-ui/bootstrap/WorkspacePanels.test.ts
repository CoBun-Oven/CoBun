import { createSessionSync } from "../WebUiClientConnection.js";
import { sidebarPinKey } from "../../workspace-protocol/SidebarOrder.js";
import { resolveProviderName } from "../../workspace-protocol/ProviderAuth.js";
import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { bindWorkspacePanels } from "./WorkspacePanels.js";

describe("workspace panel bindings", () => {
  it("gates pending actions and dispatches a pinned-chat change to the project API", async () => {
    type Factories = Parameters<typeof bindWorkspacePanels>[1];
    const sidebar = vi.fn<Factories["sidebar"]>();
    const archive = vi.fn<Factories["archive"]>();
    const provider = vi.fn<Factories["provider"]>();
    const fork = vi.fn<Factories["fork"]>();
    const api = vi.fn(async () => ({ inPlace: true }));
    const reconnect = vi.fn();
    const flushDraft = vi.fn(async () => {});
    const state = {
      status: { defaultTaskPath: "/tasks" },
      ready: true,
      busy: false,
      sessionChanging: false,
      projectLaunchPending: false,
    };
    const updateSendButtonState = vi.fn();
    const loadStatus = vi.fn(async () => {});
    const sessionSync = createSessionSync({
      state,
      updateSendButtonState,
      loadStatus,
      async loadSlashCommands() {},
      report: vi.fn(),
    });
    bindWorkspacePanels(
      {
        state,
        api,
        reconnect,
        flushDraft,
        sessionSync,
        loadStatus,
        loadSettingsCatalog: async () => {},
        updateSession: async () => {},
        showToast: () => {},
        getLanguage: () => "en",
        projectPathKey: path => path,
        workspaceName: () => "",
      },
      {
        archive,
        sidebar,
        pinKey: sidebarPinKey,
        provider,
        modelEditor: vi.fn<Factories["modelEditor"]>(),
        resolveProviderName,
        fork,
      },
      [],
    );
    const [panel] = sidebar.mock.calls[0];
    expect(panel.ready()).toBe(true);
    panel.begin();
    expect(panel.ready()).toBe(false);
    expect(updateSendButtonState).toHaveBeenCalledOnce();
    await panel.persist("unpin-chat", "project", "session");
    sessionSync.notify();
    expect(loadStatus).not.toHaveBeenCalled();
    const refresh = panel.reload();
    sessionSync.notify();
    await refresh;
    await panel.finish();
    expect(loadStatus).toHaveBeenCalledTimes(2);
    expect(panel.ready()).toBe(true);
    expect(api).toHaveBeenCalledWith("changeProject", {
      json: { action: "unpin-chat", projectId: "project", sessionId: "session" },
    });
    const [persist, controls] = archive.mock.calls[0];
    await persist("archive", "project");
    expect(flushDraft).toHaveBeenCalledOnce();
    expect(await controls.switchProject?.()).toBe(true);
    expect(api).toHaveBeenCalledWith("changeProject", {
      json: { action: "create", path: "/tasks" },
    });
    expect(reconnect).toHaveBeenCalledOnce();
  });
});
