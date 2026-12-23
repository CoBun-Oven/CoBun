import type { WorkspaceApi } from "../WebUiClientTransport.js";

interface SettingsHost {
  state: {
    status?: { workspaceScope?: string };
    shuttingDown: boolean;
    settingsPromise: Promise<void> | null;
  };
  api: WorkspaceApi;
  loadStatus: () => Promise<void>;
  loadSkills: (force: boolean) => Promise<void>;
  loadSettingsCatalog: (force: boolean) => Promise<void>;
  changeSkillSettingsPending: (delta: number) => void;
  showToast: (message: string, severity: "error") => void;
  scopeChanged: string;
}

/**
 * Serialize edits against the conversation that initiated them. Transport binds to the current
 * workspace at dispatch, so a delayed write must check its original scope before dispatch.
 */
export function createSettingsWriter(host: SettingsHost) {
  const { state, api, loadStatus, loadSkills, loadSettingsCatalog, changeSkillSettingsPending } =
    host;
  return async function applySettings(patch: Record<string, unknown>) {
    const previousRequest = state.settingsPromise;
    const scope = state.status?.workspaceScope;
    const current = () => !state.shuttingDown && scope === state.status?.workspaceScope;
    const touchesSkills = Object.keys(patch).some(key => key.startsWith("skills"));
    const media = "imageModel" in patch || "videoModel" in patch;
    if (touchesSkills) changeSkillSettingsPending(1);
    const request = (async () => {
      if (previousRequest) await previousRequest.catch(() => {});
      // WebKit may reject a read during navigation. Leave recovery to the new page.
      if (state.shuttingDown) throw new DOMException("Window closing", "AbortError");
      if (!current()) {
        host.showToast(host.scopeChanged, "error");
        throw Error(host.scopeChanged);
      }
      let settingsSaved = false;
      try {
        await api("saveSettings", { json: patch });
        settingsSaved = true;
        if (!current()) return;
        await loadStatus();
        if (!current()) return;
        if (!patch.sessionId && (media || "agentProfile" in patch)) await loadSettingsCatalog(true);
        if (touchesSkills && current()) await loadSkills(true);
      } catch (cause) {
        const error = Object.assign(
          new Error(cause instanceof Error ? cause.message : String(cause)),
          {
            settingsSaved,
            cause,
          },
        );
        if (current()) {
          const recovery = [loadStatus().catch(() => {})];
          if (touchesSkills) recovery.push(loadSkills(true).catch(() => {}));
          if (!patch.sessionId && (media || "agentProfile" in patch)) {
            recovery.push(loadSettingsCatalog(true).catch(() => {}));
          }
          await Promise.all(recovery);
          if (current()) host.showToast(error.message, "error");
        }
        throw error;
      }
    })();
    state.settingsPromise = request;
    try {
      await request;
    } finally {
      if (state.settingsPromise === request) state.settingsPromise = null;
      if (touchesSkills) changeSkillSettingsPending(-1);
    }
  };
}
