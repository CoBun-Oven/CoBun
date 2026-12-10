import type { ProviderAuthPreset } from "../../workspace-protocol/ProviderAuth.js";
import type { ArchiveAction, bindProjectArchive } from "../WebUiProjectArchive.js";
import type { createPinnedSidebar } from "../WebUiPinnedSidebar.js";
import type { createProviderAuthController } from "../WebUiClientProviderAuth.js";
import type { createForkUi } from "../WebUiForkUi.js";
import type { WorkspaceApi } from "../WebUiClientTransport.js";

interface PanelHost {
  state: { ready: boolean; busy: boolean; sessionChanging: boolean; projectLaunchPending: boolean };
  getLanguage(): string;
  api: WorkspaceApi;
  loadStatus(): Promise<unknown>;
  loadSettingsCatalog(force: boolean): Promise<unknown>;
  updateSendButtonState(): void;
  updateSession(
    input: {
      action: "delete" | "restore" | "resume" | "fork";
      sessionId?: string;
      upToMessageIndex?: number;
    },
  ): Promise<unknown>;
  showToast(message: string, kind?: string): void;
  projectPathKey(path: string): string;
  workspaceName(path?: string): string;
}

/** Connect workspace panels to the live session and shared authenticated transport. */
export function bindWorkspacePanels(
  host: PanelHost,
  factories: {
    archive: typeof bindProjectArchive;
    sidebar: typeof createPinnedSidebar;
    provider: typeof createProviderAuthController;
    fork: typeof createForkUi;
  },
  presets: readonly ProviderAuthPreset[],
) {
  const ready = () =>
    host.state.ready && !host.state.busy && !host.state.sessionChanging
    && !host.state.projectLaunchPending;
  const pending = (value: boolean) => {
    host.state.projectLaunchPending = value;
    host.updateSendButtonState();
  };
  const error = (message: string) => host.showToast(message, "error");
  const persist = async (
    action: ArchiveAction | "pin" | "unpin" | "unpin-chat",
    projectId: string,
    sessionId?: string,
  ) => {
    await host.api("changeProject", {
      json: { action, projectId, ...(sessionId ? { sessionId } : {}) },
    });
  };
  const projectArchive = factories.archive(persist, {
    ready,
    pending,
    reload: host.loadStatus,
    switchProject: async (path: string) => {
      const response = await host.api("changeProject", { json: { action: "open", path } });
      const rawUrl = typeof response.url === "string" ? response.url.trim() : "";
      if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(rawUrl)) return false;
      window.location.replace(rawUrl);
      return true;
    },
    error,
    success: () => {},
    restoreSession: sessionId => host.updateSession({ action: "restore", sessionId }),
    deleteSession: sessionId => host.updateSession({ action: "delete", sessionId }),
  });
  const pinnedSidebar = factories.sidebar({
    ready,
    pending,
    reload: host.loadStatus,
    error,
    persist,
    archiveProject: projectId => projectArchive.request(projectId),
    projectPathKey: host.projectPathKey,
    workspaceName: host.workspaceName,
  });
  const providerAuth = factories.provider({
    presets,
    async request(json) {
      const response = await host.api("manageProvider", { json });
      return {
        ok: response.ok === true,
        message: typeof response.message === "string" ? response.message : undefined,
        discoveredModels: typeof response.discoveredModels === "number"
          ? response.discoveredModels
          : undefined,
      };
    },
    reload: () => Promise.all([host.loadStatus(), host.loadSettingsCatalog(true)]),
    toast: host.showToast,
  });
  const forkUi = factories.fork({
    isBusy: () => host.state.busy || host.state.sessionChanging,
    getLanguage: host.getLanguage,
    forkSession: (options) => host.updateSession({ action: "fork", ...options }),
    resumeSession: (sessionId) => host.updateSession({ action: "resume", sessionId }),
  });
  return { projectArchive, pinnedSidebar, providerAuth, forkUi };
}
