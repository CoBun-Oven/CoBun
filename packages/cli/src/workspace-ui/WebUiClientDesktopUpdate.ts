import type { WorkspaceApi } from "./WebUiClientTransport.js";
import { sanitizeLocalWebUiUrl } from "../workspace-protocol/ProjectHandoff.js";

type UpdateAction = { action: "read" | "update" } | { action: "setAutomatic"; enabled: boolean };
type UpdatePhase =
  | "idle"
  | "checking"
  | "downloading"
  | "current"
  | "available"
  | "ready"
  | "opening"
  | "failed";

interface DesktopUpdateState {
  automatic: boolean;
  phase: UpdatePhase;
  revision: number;
  version: string;
  busy?: boolean;
}

function bindDesktopUpdate(
  t: (en: string, zh: string, tw: string) => string,
  openSettings: () => void,
  api: WorkspaceApi,
  localUrl: typeof sanitizeLocalWebUiUrl,
): void {
  const panel = document.getElementById("desktopUpdateSettings");
  const toggle = panel?.querySelector<HTMLInputElement>("#settingsAutomaticUpdates");
  const status = panel?.querySelector<HTMLElement>("#desktopUpdateStatus");
  const sub = panel?.querySelector<HTMLElement>("#desktopUpdateSub");
  const button = panel?.querySelector<HTMLButtonElement>("#desktopUpdateAction");
  const buttonLabel = button?.querySelector<HTMLElement>(".update-action-label");
  const sidebarRow = document.getElementById("sidebarUpdateRow");
  const sidebarText = document.getElementById("sidebarUpdateText");
  const sidebarVer = document.getElementById("sidebarUpdateVer");
  const aboutBadge = document.getElementById("aboutUpdateBadge");
  const host = window as Window & {
    webkit?: {
      messageHandlers?: {
        cobunDesktopUpdate?: { postMessage(action: UpdateAction): Promise<DesktopUpdateState> };
      };
    };
  };
  const bridge = host.webkit?.messageHandlers?.cobunDesktopUpdate;
  const windows = panel?.dataset.windows === "true";
  if (!panel || !toggle || !status || !button || (!bridge && !windows)) return;
  let phase: UpdatePhase = "idle";

  const checkLabel = t("Check for updates", "检查更新", "檢查更新");
  const checkingLabel = t("Checking…", "检查中…", "檢查中…");
  const downloadingLabel = t("Downloading…", "下载中…", "下載中…");
  const openingLabel = t("Opening…", "打开中…", "開啟中…");
  const downloadLabel = t("Download update", "下载更新", "下載更新");
  const installLabel = t("Install update", "安装更新", "安裝更新");
  const retryLabel = t("Try again", "重试检查", "重試檢查");
  const errorLabel = t(
    "Could not prepare the update. Try again.",
    "更新未能准备好，请重试。",
    "更新未能準備好，請重試。",
  );
  let revision = -1;
  let automatic = false;

  const focusUpdateSettings = (): void => {
    openSettings();
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    panel.classList.remove("flash-focus");
    void panel.offsetWidth;
    panel.classList.add("flash-focus");
    (button.disabled ? panel : button).focus({ preventScroll: true });
  };

  const render = (state: DesktopUpdateState): void => {
    if (state.revision < revision) return;
    phase = state.phase;
    revision = state.revision;
    automatic = state.automatic;
    toggle.checked = automatic;
    const version = state.version;
    const verTag = version ? (version.startsWith("v") ? version : `v${version}`) : "";
    const busy = ["checking", "downloading", "opening"].includes(state.phase);
    const messages: Record<UpdatePhase, string> = {
      idle: t("Desktop software updates", "桌面端软件更新", "桌面版軟體更新"),
      checking: t("Checking for updates…", "正在检查更新…", "正在檢查更新…"),
      downloading: verTag
        ? t(
          `Downloading CoBun ${verTag}…`,
          `正在下载 CoBun ${verTag}…`,
          `正在下載 CoBun ${verTag}…`,
        )
        : t("Checking and downloading…", "正在检查并下载…", "正在檢查並下載…"),
      current: t("CoBun is up to date.", "CoBun 已是最新版本。", "CoBun 已是最新版本。"),
      available: verTag
        ? t(
          `CoBun ${verTag} is available.`,
          `CoBun ${verTag} 可更新。`,
          `CoBun ${verTag} 可更新。`,
        )
        : t("A new version of CoBun is available.", "发现 CoBun 新版本。", "發現 CoBun 新版本。"),
      ready: verTag
        ? t(
          `CoBun ${verTag} is ready to install.`,
          `CoBun ${verTag} 已下载。`,
          `CoBun ${verTag} 已下載。`,
        )
        : t("An update is ready to install.", "更新已下载，可以安装。", "更新已下載，可以安裝。"),
      opening: t("Opening the installer…", "正在打开安装器…", "正在開啟安裝程式…"),
      failed: errorLabel,
    };
    const subMessages: Record<UpdatePhase, string> = {
      idle: t(
        "Background downloads verified locally with SHA-256.",
        "支持后台下载，由原生客户端通过 SHA-256 校验安装包。",
        "支援背景下載，由原生用戶端透過 SHA-256 驗證安裝套件。",
      ),
      checking: !windows
        ? t(
          "Checking signed update lists…",
          "正在检查已签名的更新列表…",
          "正在檢查已簽署的更新清單…",
        )
        : t(
          "Checking GitHub Releases for the latest desktop build…",
          "正在连接 GitHub Releases 检查最新桌面端发布…",
          "正在連線 GitHub Releases 檢查最新桌面版發布…",
        ),
      downloading: t(
        "Staging the installer in the background without interrupting your session.",
        "安装包正在后台缓存至本地，当前会话不会被中断。",
        "安裝套件正在背景快取至本機，目前對話不會被中斷。",
      ),
      current: t(
        "Verified locally with SHA-256.",
        "由原生客户端通过 SHA-256 校验安装包。",
        "由原生用戶端透過 SHA-256 驗證安裝套件。",
      ),
      available: t(
        "A newer macOS installer is ready to download.",
        "发现新版本，点击即可在后台下载 macOS 安装包。",
        "發現新版本，點擊即可在背景下載 macOS 安裝套件。",
      ),
      ready: t(
        "Verified. Open the installer, then quit CoBun before continuing.",
        "安装包已校验。打开安装器后，请先退出 CoBun 再继续安装。",
        "安裝套件已驗證。開啟安裝程式後，請先結束 CoBun 再繼續安裝。",
      ),
      opening: t(
        "Verifying CoBun.pkg and launching the macOS installer…",
        "正在校验 CoBun.pkg 并唤起 macOS 安装器…",
        "正在驗證 CoBun.pkg 並開啟 macOS 安裝程式…",
      ),
      failed: t(
        "Network error or verification mismatch. You can check again anytime.",
        "网络异常或安装包校验未通过，稍后可以重新检查。",
        "網路異常或安裝套件驗證未通過，稍後可以重新檢查。",
      ),
    };
    if (windows) {
      subMessages.available = t(
        "Download the Windows update in the background.",
        "点击后将在后台下载 Windows 更新",
        "點擊後將在背景下載 Windows 更新",
      );
      subMessages.ready = state.busy
        ? t(
          "Finish running and queued tasks before installing.",
          "请等运行中和排队中的任务结束后再安装",
          "請等執行中和排隊中的任務結束後再安裝",
        )
        : t(
          "SHA-256 verified. Installing restarts CoBun in this tab.",
          "已通过 SHA-256 校验，安装后将在此页重新打开 CoBun",
          "已通過 SHA-256 驗證，安裝後將在此頁重新開啟 CoBun",
        );
      messages.opening = t("Restarting CoBun…", "正在重启 CoBun…", "正在重新啟動 CoBun…");
      subMessages.opening = t(
        "Checking the new version before switching.",
        "正在确认新版可以打开当前对话",
        "正在確認新版可以開啟目前對話",
      );
      subMessages.failed = t(
        "Check your connection and folder permissions, then retry.",
        "请检查网络和安装目录的写入权限后重试",
        "請檢查網路和安裝目錄的寫入權限後重試",
      );
      toggle.disabled = phase === "opening";
    }
    status.textContent = messages[state.phase];
    if (sub) sub.textContent = subMessages[state.phase];

    const nextLabel = state.phase === "ready"
      ? installLabel
      : state.phase === "opening"
      ? openingLabel
      : state.phase === "downloading"
      ? downloadingLabel
      : state.phase === "checking"
      ? checkingLabel
      : state.phase === "available"
      ? downloadLabel
      : state.phase === "failed"
      ? retryLabel
      : checkLabel;
    if (buttonLabel) buttonLabel.textContent = nextLabel;
    else button.textContent = nextLabel;
    button.disabled = busy;
    button.classList.toggle("is-busy", busy);
    button.classList.toggle("is-primary", state.phase === "ready");
    panel.hidden = false;

    const showSidebar = ["downloading", "available", "ready", "opening", "failed"].includes(
      state.phase,
    );
    if (sidebarRow) {
      sidebarRow.hidden = !showSidebar;
      sidebarRow.dataset.phase = state.phase;
    }
    if (sidebarText && sidebarVer) {
      if (state.phase === "downloading") {
        sidebarText.textContent = t("Preparing update", "正在准备新版本", "正在準備新版本");
        sidebarVer.textContent = verTag;
      } else if (state.phase === "available") {
        sidebarText.textContent = t("Update available", "发现新版本", "發現新版本");
        sidebarVer.textContent = verTag;
      } else if (state.phase === "ready") {
        sidebarText.textContent = t("Update ready", "新版本已出炉", "新版本已出爐");
        sidebarVer.textContent = verTag;
      } else if (state.phase === "opening") {
        sidebarText.textContent = windows
          ? messages.opening
          : t("Opening installer…", "正在打开安装器…", "正在開啟安裝程式…");
        sidebarVer.textContent = "";
      } else if (state.phase === "failed") {
        sidebarText.textContent = t("Update check failed", "更新检查未完成", "更新檢查未完成");
        sidebarVer.textContent = "";
      }
    }

    if (aboutBadge) {
      aboutBadge.hidden = false;
      aboutBadge.className = "settings-badge settings-badge-btn";
      if (state.phase === "ready") {
        aboutBadge.textContent = verTag
          ? t(`${verTag} ready`, `${verTag} 已就绪`, `${verTag} 已就緒`)
          : t("Ready to install", "已就绪", "已就緒");
        aboutBadge.classList.add("is-ready");
      } else if (state.phase === "available") {
        aboutBadge.textContent = verTag
          ? t(`${verTag} available`, `${verTag} 可更新`, `${verTag} 可更新`)
          : t("Update available", "可更新", "可更新");
        aboutBadge.classList.add("is-available");
      } else if (state.phase === "downloading" || state.phase === "checking") {
        aboutBadge.textContent = state.phase === "downloading" ? downloadingLabel : checkingLabel;
      } else if (state.phase === "failed") {
        aboutBadge.textContent = t("Check failed", "检查失败", "檢查失敗");
        aboutBadge.classList.add("is-failed");
      } else {
        aboutBadge.textContent = t("Up to date", "已是最新", "已是最新");
      }
    }
  };

  const send = (message: UpdateAction): void => {
    const sentAt = revision;
    const pending = windows ? windowsMessage(message) : bridge!.postMessage(message);
    void pending.then(render).catch(() => {
      if (sentAt !== revision) return;
      if (windows) {
        button.disabled = false;
        toggle.disabled = false;
        button.classList.remove("is-busy");
        panel.hidden = false;
      }
      toggle.checked = automatic;
      status.textContent = errorLabel;
    });
  };

  let timer: number | undefined;
  let installing = false;
  const windowsMessage = async (message: UpdateAction): Promise<DesktopUpdateState> => {
    window.clearTimeout(timer);
    const action = message.action !== "update"
      ? message
      : phase === "ready"
      ? { action: "install", revision }
      : phase === "available"
      ? { action: "download", revision }
      : { action: "check" };
    if (action.action === "install") {
      installing = true;
      render({ phase: "opening", automatic, version: "", revision });
    }
    try {
      const result = await api("windowsUpdate", { json: action });
      const url = localUrl(result.url);
      if (action.action === "install" && url) window.location.replace(url);
      return result as unknown as DesktopUpdateState;
    } finally {
      if (action.action === "install") installing = false;
      if (!installing) {
        window.clearTimeout(timer);
        timer = window.setTimeout(
          () => send({ action: "read" }),
          message.action === "read"
            && !["checking", "downloading", "opening"].includes(phase)
            ? 30000
            : 650,
        );
      }
    }
  };

  toggle.addEventListener(
    "change",
    () => send({ action: "setAutomatic", enabled: toggle.checked }),
  );
  button.addEventListener("click", () => send({ action: "update" }));
  sidebarRow?.addEventListener("click", focusUpdateSettings);
  aboutBadge?.addEventListener("click", focusUpdateSettings);
  if (!windows)
    window.addEventListener(
      "cobun:desktop-update",
      event => render((event as CustomEvent<DesktopUpdateState>).detail),
    );
  window.addEventListener("cobun:show-update-settings", focusUpdateSettings);
  if (windows)
    window.addEventListener("cobun:session-ready", () => send({ action: "read" }), { once: true });
  else send({ action: "read" });
}

export const WEB_UI_CLIENT_DESKTOP_UPDATE_SCRIPT =
  `(${bindDesktopUpdate.toString()})(stageCopy, () => {
    setInspector(true, "settings");
    navigateSettingsSection("settingsGeneral");
  }, api, ${sanitizeLocalWebUiUrl.toString()});\n`;
