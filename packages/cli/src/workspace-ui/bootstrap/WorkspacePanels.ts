import type { createSessionSync } from "../WebUiClientConnection.js";
import type {
  ProviderAuthPreset,
  resolveProviderName,
} from "../../workspace-protocol/ProviderAuth.js";
import type { ArchiveAction, bindProjectArchive } from "../WebUiProjectArchive.js";
import type { sidebarPinKey } from "../../workspace-protocol/SidebarOrder.js";
import type { createPinnedSidebar } from "../WebUiPinnedSidebar.js";
import type { createProviderAuthController } from "../WebUiClientProviderAuth.js";
import type { bindProviderModels } from "../ProviderModels.js";
import type { createForkUi } from "../WebUiForkUi.js";
import type { WorkspaceApi } from "../WebUiClientTransport.js";

interface PanelHost {
  state: {
    status?: { provider?: { id?: string }; defaultTaskPath?: string };
    ready: boolean;
    busy: boolean;
    sessionChanging: boolean;
    projectLaunchPending: boolean;
  };
  reconnect(): void;
  flushDraft(): Promise<unknown>;
  getLanguage(): string;
  api: WorkspaceApi;
  loadStatus(): Promise<unknown>;
  loadSettingsCatalog(force: boolean): Promise<unknown>;
  sessionSync: ReturnType<typeof createSessionSync>;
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
    pinKey: typeof sidebarPinKey;
    provider: typeof createProviderAuthController;
    modelEditor: typeof bindProviderModels;
    resolveProviderName: typeof resolveProviderName;
    fork: typeof createForkUi;
  },
  presets: readonly ProviderAuthPreset[],
) {
  const ready = () =>
    host.state.ready && !host.state.busy && !host.state.sessionChanging
    && !host.state.projectLaunchPending;
  const projectChange = {
    begin() {
      host.state.projectLaunchPending = true;
      host.sessionSync.begin();
    },
    async finish() {
      host.state.projectLaunchPending = false;
      await host.sessionSync.finish();
    },
    reload: () => host.sessionSync.refresh(),
  };
  const error = (message: string) => host.showToast(message, "error");
  const persist = async (
    action: ArchiveAction | "pin" | "unpin" | "pin-chat" | "unpin-chat",
    projectId: string,
    sessionId?: string,
  ) => {
    if (action === "archive") await host.flushDraft();
    await host.api("changeProject", {
      json: { action, projectId, ...(sessionId ? { sessionId } : {}) },
    });
  };
  const projectArchive = factories.archive(persist, {
    ready,
    ...projectChange,
    switchProject: async path => {
      const target = path ?? host.state.status?.defaultTaskPath;
      if (!target) return false;
      const response = await host.api("changeProject", {
        json: { action: path ? "open" : "create", path: target },
      });
      if (response.inPlace) {
        host.reconnect();
        return true;
      }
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
    pinKey: factories.pinKey,
    ready,
    ...projectChange,
    error,
    persist,
    saveExpansion: projectExpansion =>
      host.api("changeProject", { json: { action: "layout", projectExpansion } }),
    archiveProject: projectId => projectArchive.request(projectId),
    projectPathKey: host.projectPathKey,
    workspaceName: host.workspaceName,
  });
  const providerAuth = factories.provider({
    modelEditor: factories.modelEditor,
    language: host.getLanguage,
    presets,
    resolveProviderName: factories.resolveProviderName,
    async hearthBalance(revision, signal) {
      const data = await host.api("hearthBalance", { signal });
      return data.revision === revision && typeof data.availableMicros === "number"
          && Number.isSafeInteger(data.availableMicros)
        ? data.availableMicros
        : null;
    },
    async request(json, signal, onDeviceCode) {
      const response = await host.api("manageProvider", { json, signal, onDeviceCode });
      return {
        ok: response.ok === true,
        catalog: Array.isArray(response.catalog)
          ? response.catalog.filter((id): id is string => typeof id === "string")
          : undefined,
        firstSignIn: response.firstSignIn === true,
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
