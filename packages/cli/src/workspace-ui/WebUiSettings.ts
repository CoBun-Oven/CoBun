import { renderCoBunMark } from "./WebUiBrand.js";
import { renderUiIcon } from "./WebUiIcon.js";
import type { WebUiCopy, WebUiLanguage } from "./WebUiCopy.js";
import { renderWorkflowForm } from "./WebUiWorkflowForm.js";

type SettingsPane =
  | "settingsGeneral"
  | "settingsAppearance"
  | "settingsModels"
  | "settingsSecurity"
  | "settingsCapabilities"
  | "settingsAbout";

const paneIcons: Record<SettingsPane, string> = {
  settingsGeneral:
    '<circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v2.2m0 14.6v2.2M5.28 5.28l1.56 1.56m10.32 10.32 1.56 1.56M2.5 12h2.2m14.6 0h2.2M6.84 17.16l-1.56 1.56M18.72 5.28l-1.56 1.56"/>',
  settingsAppearance:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none"/>',
  settingsModels: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z M12 12 4 7.5M12 12l8-4.5M12 12v9"/>',
  settingsSecurity: '<path d="M12 3 5 6v6c0 5 3.5 8 7 9 3.5-1 7-4 7-9V6l-7-3Z"/>',
  settingsCapabilities:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/>',
  settingsAbout:
    '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 10h2m3 0h2m3 0h0M7 14h10"/>',
};

export function renderWebUiSettings(
  copy: WebUiCopy,
  language: WebUiLanguage,
  desktop: boolean,
  version: string,
  t: (en: string, zh: string, tw: string) => string,
): string {
  const titles: Record<SettingsPane, string> = {
    settingsGeneral: t("General", "通用", "一般"),
    settingsAppearance: t("Appearance", "外观", "外觀"),
    settingsModels: t("Models & Reasoning", "模型与推理", "模型與推理"),
    settingsSecurity: t("Sandbox & Security", "沙箱与安全", "沙箱與安全"),
    settingsCapabilities: t("Skills & MCP", "Skills 与 MCP", "Skills 與 MCP"),
    settingsAbout: t("Shortcuts & About", "快捷键与关于", "快速鍵與關於"),
  };

  const row = (title: string, description: string, control: string) => `<div class="settings-row">
      <div class="settings-row-info">
        <h3 class="settings-row-title">${title}</h3>${
          description ? `<p class="settings-row-desc">${description}</p>` : ""
        }
      </div>
      ${control}
    </div>`;

  const card = (title: string, contents: string) =>
    `<h3 class="settings-group-label">${title}</h3><div class="settings-card">${contents}</div>`;
  const badge = (value: string, id = "") =>
    `<span class="settings-badge"${id ? ` id="${id}"` : ""}>${value}</span>`;
  const toggle = (id: string, label: string) =>
    `<label class="switch"><input id="${id}" type="checkbox" role="switch" aria-label="${label}" /><span class="switch-track" aria-hidden="true"></span></label>`;

  const automaticUpdates = t(
    "Automatically check and download updates",
    "自动检查并下载更新",
    "自動檢查並下載更新",
  );
  const updates = desktop
    ? `<section id="desktopUpdateSettings" class="settings-update-section" tabindex="-1" hidden>${
      card(
        t("Software Updates", "软件更新", "軟體更新"),
        row(
          '<span id="desktopUpdateStatus" role="status" aria-live="polite"></span>',
          `<span id="desktopUpdateSub">${
            t(
              `Current version v${version} · Verified locally with SHA-256`,
              `当前版本 v${version} · 由原生客户端通过 SHA-256 校验安装包`,
              `目前版本 v${version} · 由原生用戶端透過 SHA-256 驗證安裝套件`,
            )
          }</span>`,
          `<button id="desktopUpdateAction" class="secondary-button update-action-btn" type="button"><span class="update-spinner" aria-hidden="true"></span><span class="update-action-label">${
            t("Check for updates", "检查更新", "檢查更新")
          }</span></button>`,
        ) + row(
          automaticUpdates,
          t(
            "Download in the background. Install when you choose, then reopen CoBun.",
            "在后台静默下载安装包。由你决定何时安装，装完后重新打开 CoBun。",
            "在背景靜默下載安裝套件。由你決定何時安裝，安裝後重新開啟 CoBun。",
          ),
          toggle("settingsAutomaticUpdates", automaticUpdates),
        ),
      )
    }</section>`
    : "";

  const appearance = card(
    t("Theme & Surface", "主题与界面", "主題與介面"),
    row(
      t("Theme", "主题色温", "主題色溫"),
      t(
        "Warm porcelain light and warm rock dark, applied to the entire interface and specimen boxes.",
        "暖瓷浅色与暖岩深色，实时同步全界面与标本盒",
        "暖瓷淺色與暖岩深色，即時同步整個介面與標本盒",
      ),
      `<div class="settings-segmented segmented" id="themeOptions" role="group" aria-label="${copy.theme}">
        <button type="button" data-theme-value="system" aria-pressed="false">${copy.system}</button>
        <button type="button" data-theme-value="light" aria-pressed="false">${copy.light}</button>
        <button type="button" data-theme-value="dark" aria-pressed="false">${copy.dark}</button>
      </div>`,
    ) + row(
      t("Window chrome", "窗口外壳样式", "視窗外殼樣式"),
      desktop
        ? t(
          "Uses the native macOS window controls.",
          "由 macOS 提供原生红绿灯与标题栏",
          "由 macOS 提供原生紅綠燈與標題列",
        )
        : t(
          "Window controls are provided by the browser.",
          "由当前浏览器提供窗口控件",
          "由目前的瀏覽器提供視窗控制項",
        ),
      badge(desktop ? "macOS" : t("Browser", "浏览器", "瀏覽器")),
    ),
  );

  const general = card(
    t("Language & Interaction", "语言与交互", "語言與互動"),
    row(
      copy.language,
      copy.languageDescription,
      `<div class="settings-segmented segmented language-options" id="languageOptions" role="group" aria-label="${copy.language}">
        <button type="button" data-language-value="zh" aria-pressed="false">${copy.languageSimplified}</button>
        <button type="button" data-language-value="zh-TW" aria-pressed="false">${copy.languageTraditional}</button>
        <button type="button" data-language-value="en" aria-pressed="false">${copy.languageEnglish}</button>
      </div>`,
    ) + row(
      t("Default startup view", "默认启动视图", "預設啟動檢視"),
      t(
        "Choose which view opens when starting the local workspace.",
        "选择打开本地工作区时显示的视图",
        "選擇開啟本機工作區時顯示的檢視",
      ),
      `<div class="settings-segmented segmented" id="startupOptions" role="group" aria-label="${
        t("Default startup view", "默认启动视图", "預設啟動檢視")
      }">
        <button type="button" data-startup-view="task" aria-pressed="false">Task</button>
        <button type="button" data-startup-view="chat" aria-pressed="true">Chat</button>
      </div>`,
    ) + row(
      t("3D specimen entrance", "标本盒 3D 入场动效", "標本盒 3D 進場動效"),
      t(
        "Animate the six boxes when the empty Chat view opens.",
        "切入 Chat 空状态时播放立体翻倒与接力动效",
        "切入 Chat 空白檢視時播放立體翻倒與接力動效",
      ),
      toggle(
        "settingsSpecimenMotion",
        t("3D specimen entrance", "标本盒 3D 入场动效", "標本盒 3D 進場動效"),
      ),
    ),
  ) + updates;

  const models = card(
    t("Default profile", "默认主力配置", "預設主要設定"),
    row(
      t("Default chat and coding model", "默认对话与编程模型", "預設對話與程式設計模型"),
      t(
        "Updates the model shown in the composer.",
        "同步更新输入框的模型选择器",
        "同步更新輸入框的模型選擇器",
      ),
      `<select class="field-control settings-select" id="settingsModelSelect" aria-label="${copy.model}"></select>`,
    )
      + row(
        copy.agentProfile,
        copy.agentProfileDescription,
        `<select class="field-control settings-select" id="settingsAgentProfileSelect" aria-label="${copy.agentProfile}"><option value="">${copy.agentProfileAutomatic}</option></select>`,
      )
      + row(
        `<label for="customModel">${copy.customModel}</label>`,
        "",
        `<div class="inline-field settings-model-field">
        <input id="customModel" type="text" maxlength="200" placeholder="deepseek-v4-pro" />
        <button class="secondary-button" id="applyModel" type="button" disabled>${copy.apply}</button>
      </div>`,
      ),
  ) + card(
    t("Web Search & Credentials", "联网搜索与密钥", "網路搜尋與金鑰"),
    row(copy.webSearch, copy.webSearchDescription, toggle("searchEnabled", copy.webSearch))
      + `<div id="searchDependencies">${
        row(
          `<span id="searchProviderLabel">${copy.searchProvider}</span>`,
          t(
            "Uses the search configuration shared with the CLI.",
            "与 CLI 共享搜索引擎配置",
            "與 CLI 共用搜尋引擎設定",
          ),
          `<div class="select-control field-select-control settings-select-control" data-select-control>
        <select class="native-select-proxy" id="searchProvider" aria-labelledby="searchProviderLabel" tabindex="-1" aria-hidden="true" hidden>
          <option value="auto">Auto</option><option value="searxng">SearXNG</option><option value="tavily">Tavily</option>
          <option value="deepseek">DeepSeek ($0.00075/search)</option><option value="bing">Bing</option><option value="duckduckgo">DuckDuckGo</option>
        </select>
        <button class="select-trigger field-select-trigger settings-select" id="searchProviderTrigger" type="button" aria-labelledby="searchProviderLabel" aria-haspopup="listbox" aria-controls="searchProviderMenu" aria-expanded="false">
          <span class="select-value">Auto</span>${renderUiIcon("down")}
        </button>
        <div class="select-menu field-select-menu" id="searchProviderMenu" role="listbox" aria-labelledby="searchProviderLabel" hidden></div>
      </div>`,
        )
      }${
        row(
          `<label for="searchMax">${copy.searchResults}</label>`,
          "",
          '<input class="field-control settings-number" id="searchMax" type="number" min="1" max="20" />',
        )
      }</div>`
      + row(
        t("Provider credentials", "模型凭据", "模型憑證"),
        t(
          "Manage provider credentials using the CoBun sign-in command.",
          "通过 CoBun 登录命令管理模型凭据",
          "透過 CoBun 登入指令管理模型憑證",
        ),
        badge("cobun login"),
      ),
  );

  const security = card(
    t("Execution Isolation", "执行隔离", "執行隔離"),
    row(
      t("Process sandbox policy", "操作系统进程沙箱", "作業系統程序沙箱"),
      t(
        "Controls the isolation required for shell commands.",
        "显示当前 Shell 命令的隔离策略",
        "顯示目前 Shell 指令的隔離策略",
      ),
      badge("—", "settingsSandboxPolicy"),
    )
      + row(
        copy.permission,
        copy.permissionDescription,
        `<div class="settings-segmented segmented" id="permissionSegments" role="group" aria-label="${copy.permission}">
        <button type="button" data-mode="normal" aria-pressed="false">${copy.modeNormal}</button>
        <button type="button" data-mode="strict" aria-pressed="false">${copy.modeStrict}</button>
        <button type="button" data-mode="plan" aria-pressed="false">${copy.modePlan}</button>
        <button type="button" data-mode="auto" aria-pressed="false">${copy.modeAuto}</button>
      </div>`,
      )
      + `<p class="permission-summary settings-inset" id="permissionSummary" role="status" aria-live="polite">${copy.permissionGuardLabel}</p>`
      + row(
        `<label for="agentMaxIterations">${copy.agentMaxIterations}</label>`,
        `<span id="agentMaxIterationsDescription">${copy.agentMaxIterationsDescription}</span>`,
        '<input class="field-control settings-number" id="agentMaxIterations" type="number" min="1" max="1000" step="20" value="200" inputmode="numeric" aria-describedby="agentMaxIterationsDescription" />',
      ),
  ) + card(
    t("Checkpoints & Browser", "检查点与浏览器协同", "檢查點與瀏覽器協作"),
    row(
      t("Edit checkpoints", "改动检查点", "變更檢查點"),
      t(
        "Review and restore checkpoints from the workbench.",
        "在工作台的改动面板查看检查点与回退选项",
        "在工作臺的變更面板檢視檢查點與回復選項",
      ),
      badge(t("Changes", "改动", "變更")),
    )
      + row(
        t("CoBun Browser", "CoBun Browser", "CoBun Browser"),
        t(
          "The workbench hosts the workspace’s browser view.",
          "工作台提供当前工作区的浏览器视图",
          "工作臺提供目前工作區的瀏覽器檢視",
        ),
        badge(t("Browser workbench", "浏览器工作台", "瀏覽器工作臺")),
      ),
  );

  const extensions = card(
    t("MCP Tool Services", "MCP 工具服务", "MCP 工具服務"),
    row(
      t("Configured services", "已配置的服务", "已設定的服務"),
      t(
        "Runtime configuration for this workspace.",
        "显示此工作区的运行时配置",
        "顯示此工作區的執行階段設定",
      ),
      badge("—", "settingsMcpState"),
    )
      + '<div id="settingsMcpServers"></div>',
  ) + card(
    t("Skills Directory", "Skills 目录", "Skills 目錄"),
    row(
      copy.skills,
      `<code>~/.cobun/skills</code> · <code>.cobun/skills</code>`,
      toggle("skillsEnabled", copy.skills),
    )
      + `<div class="settings-capabilities settings-inset">
            <div class="skill-controls" id="skillControls">
              <div class="capability-toolbar">
                <div>
                  <strong>${copy.capabilities}</strong>
                  <span>${copy.capabilitiesDescription}</span>
                </div>
                <button class="secondary-button capability-add-button" id="addCapabilityButton" type="button" aria-expanded="false" aria-controls="capabilityCreator">${copy.addCapability}</button>
              </div>
              <form class="capability-creator" id="capabilityCreator" novalidate hidden>
                <div class="segmented capability-kind" id="capabilityKind">
                  <button type="button" data-capability-kind="skill" aria-pressed="true">${copy.addSkill}</button>
                  <button type="button" data-capability-kind="workflow" aria-pressed="false">${copy.addWorkflow}</button>
                </div>
                <label class="field-label" for="capabilityTemplate">${copy.capabilityTemplate}</label>
                <select class="field-control capability-template" id="capabilityTemplate">
                  <option value="blank">${copy.templateBlank}</option>
                  <option value="review">${copy.templateReview}</option>
                  <option value="research">${copy.templateResearch}</option>
                  <option value="mcm">${copy.templateMcm}</option>
                </select>
                <div class="capability-skill-fields" id="capabilitySkillFields">
                  <label class="field-label" for="capabilityScope">${copy.capabilityScope}</label>
                  <select class="field-control" id="capabilityScope">
                    <option value="local">${copy.scopeLocal}</option>
                    <option value="versioned">${copy.scopeVersioned}</option>
                  </select>
                </div>
                <label class="field-label" for="capabilityName">${copy.capabilityName}</label>
                <input class="field-control" id="capabilityName" type="text" maxlength="48" pattern="[a-z0-9][a-z0-9-]*" placeholder="data-review" autocomplete="off" required />
                <label class="field-label" for="capabilityDescription">${copy.capabilityDescription}</label>
                <input class="field-control" id="capabilityDescription" type="text" maxlength="2000" autocomplete="off" required />
                <label class="field-label" for="capabilityInstructions">${copy.capabilityInstructions}</label>
                <textarea class="field-control capability-instructions" id="capabilityInstructions" maxlength="24000" required></textarea>
                ${renderWorkflowForm(copy, language)}
                <p class="capability-form-error" id="capabilityFormError" role="alert" hidden></p>
                <div class="capability-creator-actions">
                  <button class="text-button" id="cancelCapabilityButton" type="button">${copy.cancel}</button>
                  <button class="secondary-button" id="createCapabilityButton" type="submit">${copy.create}</button>
                </div>
              </form>
              <div class="segmented" id="skillActivationSegments">
                <button type="button" data-skill-activation="auto" aria-pressed="false">${copy.skillAuto}</button>
                <button type="button" data-skill-activation="explicit" aria-pressed="false">${copy.skillExplicit}</button>
              </div>
              <div class="skill-limit-row">
                <label class="field-label" for="skillsMaxActive">${copy.skillMaxActive}</label>
                <input class="field-control" id="skillsMaxActive" type="number" min="0" max="8" />
                <button class="secondary-button" id="refreshSkills" type="button">${copy.refresh}</button>
              </div>
              <div class="skill-summary" id="skillSummary" role="status"></div>
              <div class="skill-list" id="skillList"><p class="review-empty">${copy.noSkills}</p></div>
              <div class="capability-subheading"><strong>${copy.workflows}</strong><span><button class="text-button" id="exportCapabilityCatalog" type="button">${copy.exportCatalog}</button> · <b id="workflowCount">0</b></span></div>
              <div class="workflow-list" id="workflowList"><p class="review-empty">${copy.noWorkflows}</p></div>
              <div class="skill-diagnostics" id="skillDiagnostics"></div>
            </div>
      </div>`,
  );

  const shortcut = (label: string, key: string) =>
    row(label, "", `<kbd class="settings-key" data-primary-key="${key}">Ctrl ${key}</kbd>`);
  const about = card(
    t("Global Shortcuts", "全局快捷键", "全域快速鍵"),
    shortcut(t("Open Commands & Skills", "打开命令与 Skills 面板", "開啟命令與 Skills 面板"), "K")
      + shortcut(t("Toggle the left sidebar", "展开 / 折叠左侧导航栏", "展開／收合左側導覽列"), "B")
      + shortcut(
        t("Toggle the Task workbench", "展开 / 收起右侧工作台", "展開／收合右側工作臺"),
        "\\",
      )
      + shortcut(t("Open preferences", "打开偏好设置", "開啟偏好設定"), ","),
  ) + card(
    t("About CoBun", "关于桌面端", "關於桌面版"),
    `<div class="settings-row">
      <div class="settings-about-brand">${renderCoBunMark("settings-mark")}
        <div class="settings-row-info"><h3 class="settings-row-title">${
          desktop ? "CoBun Desktop" : "CoBun"
        } · v${version}</h3>
        <p class="settings-row-desc">Apache-2.0 · ${
          t("Local loopback", "仅监听本地回环", "僅監聽本機迴路")
        } 127.0.0.1</p></div>
      </div>${
        desktop
          ? `<button class="settings-badge settings-badge-btn" id="aboutUpdateBadge" type="button" title="${
            t("Open software update settings", "前往软件更新设置", "前往軟體更新設定")
          }" hidden>${t("Up to date", "已是最新", "已是最新")}</button>`
          : ""
      }
    </div>`,
  );

  const panes: Record<SettingsPane, string> = {
    settingsGeneral: general,
    settingsAppearance: appearance,
    settingsModels: models,
    settingsSecurity: security,
    settingsCapabilities: extensions,
    settingsAbout: about,
  };

  return `<button class="inspector-backdrop" id="inspectorBackdrop" type="button" aria-label="${copy.close}" tabindex="-1" hidden></button>
    <aside class="inspector" id="inspector" role="dialog" aria-modal="true" aria-label="${copy.settings}" aria-hidden="true" tabindex="-1" inert>
      <div class="settings-sheet" id="settingsPanel">
        <header class="inspector-header settings-head">
          <h2 id="settingsTitle">${titles.settingsGeneral}</h2>
          <button class="icon-button" id="inspectorClose" type="button" aria-label="${copy.close}" title="${copy.close} (Esc)">${
            renderUiIcon("close")
          }</button>
        </header>
        <aside class="settings-rail">
          <div class="settings-rail-title">${copy.settings}</div>
          <nav class="settings-index" role="tablist" aria-label="${copy.settingsSections}">
            ${
              (Object.keys(panes) as SettingsPane[]).map((
                id,
              ) => `<button id="${id}Tab" type="button" role="tab" data-settings-target="${id}" aria-controls="${id}" aria-selected="${
                id === "settingsGeneral"
              }" tabindex="${id === "settingsGeneral" ? 0 : -1}">
              <svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">${
                paneIcons[id]
              }</svg><span>${titles[id]}</span>
            </button>`).join("")
            }
          </nav>
        </aside>
        <div class="inspector-content settings-body" id="inspectorContent">
          ${
            (Object.keys(panes) as SettingsPane[]).map((id) =>
              `<section class="settings-pane" id="${id}" role="tabpanel" aria-labelledby="${id}Tab" tabindex="-1"${
                id === "settingsGeneral" ? "" : " hidden"
              }>${panes[id]}</section>`
            ).join("")
          }
        </div>
      </div>
    </aside>`;
}
