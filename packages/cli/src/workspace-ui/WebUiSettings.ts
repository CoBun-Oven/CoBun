import {
  hasFixedProviderUrl,
  type ProviderAuthPreset,
  type ProviderFormPreset,
} from "../workspace-protocol/ProviderAuth.js";
import { renderCoBunMark } from "./WebUiBrand.js";
import { renderUiIcon, type UiIcon } from "./WebUiIcon.js";
import type { WebUiCopy, WebUiLanguage } from "./WebUiCopy.js";
import { renderWorkflowForm } from "./WebUiWorkflowForm.js";

type SettingsPane =
  | "settingsGeneral"
  | "settingsAppearance"
  | "settingsModels"
  | "settingsSearch"
  | "settingsCapabilities"
  | "settingsSecurity"
  | "settingsArchived"
  | "settingsAbout";

const paneIcons: Record<SettingsPane, string> = {
  settingsGeneral:
    '<circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v2.2m0 14.6v2.2M5.28 5.28l1.56 1.56m10.32 10.32 1.56 1.56M2.5 12h2.2m14.6 0h2.2M6.84 17.16l-1.56 1.56M18.72 5.28l-1.56 1.56"/>',
  settingsAppearance:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none"/>',
  settingsModels: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z M12 12 4 7.5M12 12l8-4.5M12 12v9"/>',
  settingsSearch:
    '<circle cx="12" cy="12" r="8.5"/><path d="m15.3 8.7-1.9 4.7-4.7 1.9 1.9-4.7 4.7-1.9Z"/>',
  settingsCapabilities:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/>',
  settingsSecurity: '<path d="M12 3 5 6v6c0 5 3.5 8 7 9 3.5-1 7-4 7-9V6l-7-3Z"/>',
  settingsArchived:
    '<path d="M4 7.5h16v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-11Z"/><path d="M3 4.5h18v3H3v-3Z"/><path d="M9.5 12h5"/>',
  settingsAbout:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 10.75v5"/><circle cx="12" cy="7.75" r="0.95" fill="currentColor" stroke="none"/>',
};

export type WorkspaceHost = "browser" | "macOS" | "Windows" | "Linux";

export function renderWebUiSettings(
  copy: WebUiCopy,
  language: WebUiLanguage,
  host: WorkspaceHost,
  version: string,
  t: (en: string, zh: string, tw: string) => string,
  providerPresets: readonly ProviderFormPreset[],
  windowsUpdate = false,
): string {
  const desktop = host === "macOS";
  const escapeMarkup = (value: string) =>
    value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll(
      '"',
      "&quot;",
    );
  const titles: Record<SettingsPane, string> = {
    settingsGeneral: t("General", "通用", "一般"),
    settingsAppearance: t("Appearance", "外观", "外觀"),
    settingsModels: t("Models & Providers", "模型与服务", "模型與服務"),
    settingsSearch: t("Search & Agent", "搜索与智能体", "搜尋與智慧體"),
    settingsCapabilities: t("Skills & MCP", "Skills 与 MCP", "Skills 與 MCP"),
    settingsSecurity: t("Security & Privacy", "安全与隐私", "安全與隱私"),
    settingsArchived: t("Archived", "已归档", "已封存"),
    settingsAbout: t("About & Updates", "关于与更新", "關於與更新"),
  };

  const modeText = (chat: string, task: string) =>
    `<span class="chat-label">${chat}</span><span class="task-label">${task}</span>`;
  const row = (
    title: string,
    description: string,
    control: string,
    { taskOnly, icon }: { taskOnly?: boolean; icon?: UiIcon } = {},
  ) => `<div class="settings-row${taskOnly ? " task-label" : ""}">
      <div class="settings-row-info">
        ${icon ? `<span class="settings-symbol">${renderUiIcon(icon)}</span>` : ""}
        <h3 class="settings-row-title">${title}</h3>${
          description ? `<p class="settings-row-desc">${description}</p>` : ""
        }
      </div>
      ${control}
    </div>`;

  const card = (
    title: string,
    contents: string,
    { taskOnly }: { taskOnly?: boolean } = {},
  ) =>
    `<section class="settings-section${
      taskOnly ? " task-label" : ""
    }"><h3 class="settings-group-label">${title}</h3><div class="settings-card">${contents}</div></section>`;
  const advancedButton = (
    id: string,
    controls: string,
  ) => `<button id="${id}" type="button" class="model-page-toggle" aria-controls="${controls}" aria-expanded="false">
      <span>${t("Advanced", "高级", "進階")}</span><span>${t("Basic", "基本", "基本")}</span>
    </button>`;
  const badge = (value: string, id = "") =>
    `<span class="settings-badge"${id ? ` id="${id}"` : ""}>${value}</span>`;
  const toggle = (id: string, label: string) =>
    `<label class="switch"><input id="${id}" type="checkbox" role="switch" aria-label="${label}" /><span class="switch-track" aria-hidden="true"></span></label>`;

  const automaticUpdates = t(
    "Automatically check and download updates",
    "自动检查并下载更新",
    "自動檢查並下載更新",
  );
  const updates = desktop || windowsUpdate
    ? `<section id="desktopUpdateSettings" data-windows="${windowsUpdate}" class="settings-update-section" tabindex="-1" hidden>${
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
          { icon: "download" },
        ) + row(
          automaticUpdates,
          t(
            "Download in the background. Install and restart when ready",
            "在后台下载，点击安装后自动重启 CoBun",
            "在背景下載，點擊安裝後自動重新啟動 CoBun",
          ),
          toggle("settingsAutomaticUpdates", automaticUpdates),
          { icon: "reload" },
        ),
      )
    }</section>`
    : "";

  const chatSize = t("Chat text size", "聊天字号", "聊天字號");
  const smaller = t("Decrease text size", "减小字号", "縮小字號");
  const larger = t("Increase text size", "增大字号", "放大字號");
  const appearance = card(
    t("Theme & Typography", "主题与排版", "主題與排版"),
    row(
      t("Theme", "界面主题", "介面主題"),
      "",
      `<div class="settings-segmented segmented" id="themeOptions" role="group" aria-label="${copy.theme}">
        <button type="button" data-theme-value="system" aria-pressed="false">${copy.system}</button>
        <button type="button" data-theme-value="light" aria-pressed="false">${copy.light}</button>
        <button type="button" data-theme-value="dark" aria-pressed="false">${copy.dark}</button>
      </div>`,
      { icon: "appearance" },
    ) + row(
      chatSize,
      "",
      `<div id="chatTextSize" role="group" aria-label="${chatSize}">
        <button type="button" id="chatTextSmaller" aria-label="${smaller}" title="${smaller}">−</button>
        <output id="chatTextValue" aria-live="polite">14 px</output>
        <button type="button" id="chatTextLarger" aria-label="${larger}" title="${larger}">+</button>
      </div>`,
      { icon: "textSize" },
    ),
  ) + card(
    t("Canvas & Motion", "画布与动效", "畫布與動效"),
    row(
      t("HTML preview background", "HTML 预览背景", "HTML 預覽背景"),
      t(
        "Float visual HTML directly on the canvas",
        "图形类 HTML 默认透明融入画布",
        "圖形類 HTML 預設透明融入畫布",
      ),
      `<div class="settings-segmented segmented" id="htmlPreviewOptions" role="group" aria-label="${
        t("HTML preview background", "HTML 预览背景", "HTML 預覽背景")
      }">
        <button type="button" data-html-preview="transparent" aria-pressed="true">${
          t("None", "无背景", "無背景")
        }</button>
        <button type="button" data-html-preview="original" aria-pressed="false">${
          t("Original", "网页原色", "網頁原色")
        }</button>
      </div>`,
      { icon: "layers" },
    ) + row(
      t("3D specimen entrance", "标本盒 3D 入场动效", "標本盒 3D 進場動效"),
      modeText(
        t("Animate the boxes in new chats", "新建对话时播放入场动画", "新增對話時播放進場動畫"),
        t(
          "Animate the six boxes when the empty Chat view opens",
          "切入 Chat 空状态时播放立体翻倒与接力动效",
          "切入 Chat 空白檢視時播放立體翻倒與接力動效",
        ),
      ),
      toggle(
        "settingsSpecimenMotion",
        t("3D specimen entrance", "标本盒 3D 入场动效", "標本盒 3D 進場動效"),
      ),
      { icon: "package" },
    ),
  );

  const general = card(
    t("Basics", "基础偏好", "基礎偏好"),
    row(
      copy.language,
      modeText(
        t("Choose the interface language", "选择界面显示语言", "選擇介面顯示語言"),
        copy.languageDescription,
      ),
      `<div class="settings-segmented segmented language-options" id="languageOptions" role="group" aria-label="${copy.language}">
        <button type="button" data-language-value="zh" aria-pressed="false">${copy.languageSimplified}</button>
        <button type="button" data-language-value="zh-TW" aria-pressed="false">${copy.languageTraditional}</button>
        <button type="button" data-language-value="en" aria-pressed="false">${copy.languageEnglish}</button>
      </div>`,
      { icon: "language" },
    ) + row(
      t("Default startup view", "默认启动视图", "預設啟動檢視"),
      modeText(
        t(
          "Choose what opens when CoBun starts",
          "选择启动 CoBun 时打开的视图",
          "選擇啟動 CoBun 時開啟的檢視",
        ),
        t(
          "Choose which view opens when starting the local workspace",
          "选择打开本地工作区时显示的视图",
          "選擇開啟本機工作區時顯示的檢視",
        ),
      ),
      `<div class="settings-segmented segmented" id="startupOptions" role="group" aria-label="${
        t("Default startup view", "默认启动视图", "預設啟動檢視")
      }">
        <button type="button" data-startup-view="task" aria-pressed="false">Task</button>
        <button type="button" data-startup-view="chat" aria-pressed="true">Chat</button>
      </div>`,
      { icon: "home" },
    ),
  ) + card(
    t("Gestures & Navigation", "手势与导航", "手勢與導覽"),
    row(
      t("Swipe back gesture", "返回手势", "返回手勢"),
      t(
        "Two-finger horizontal swipe to go back in views and previews",
        "双指横滑返回上一级页面或总览",
        "雙指橫滑返回上一層頁面或總覽",
      ),
      `<div class="settings-segmented segmented" id="outputSwipeOptions" role="group" aria-label="${
        t("Swipe back gesture", "返回手势", "返回手勢")
      }">
        <button type="button" data-output-swipe="system" aria-pressed="true">${
          t("System", "跟随系统", "跟隨系統")
        }</button>
        <button type="button" data-output-swipe="left" aria-pressed="false">${
          t("Swipe left", "双指左移", "雙指左移")
        }</button>
        <button type="button" data-output-swipe="right" aria-pressed="false">${
          t("Swipe right", "双指右移", "雙指右移")
        }</button>
      </div>`,
      { icon: "swipe" },
    ),
  );

  const providerChoice = (
    id: ProviderAuthPreset,
    name: string,
    url = "",
    needsKey = true,
    title = name,
  ) => `<button type="button" class="${
    id.startsWith("custom-") ? "provider-auth-add-btn" : "provider-choice"
  }" data-preset="${id}" data-title="${escapeMarkup(title)}"
      data-base-url="${escapeMarkup(url)}" data-fixed-url="${
        hasFixedProviderUrl(id)
      }" data-needs-key="${needsKey}"
      aria-haspopup="dialog" aria-controls="providerEditor">
      <span>${escapeMarkup(name)}</span>
      ${url ? "<small></small>" : ""}
    </button>`;

  const revealLabels = `data-show="${t("Show", "显示", "顯示")}" data-hide="${
    t("Hide", "隐藏", "隱藏")
  }"`;

  const apiKeysCard = `<section class="provider-auth-section" id="providerAuthSection"
    data-balance="${t("Balance", "余额", "餘額")}"
    data-refresh-balance="${
      t("Refresh Hearth balance", "刷新 Hearth 余额", "重新整理 Hearth 餘額")
    }"
    data-pairing="${t("Pairing code {code}", "配对码 {code}", "配對碼 {code}")}"
    data-oauth-cancel="${t("Cancel", "取消", "取消")}"
    data-oauth-success="${
      t(
        "{name} connected. Pick a model and start chatting",
        "已连接 {name}，选个模型，趁热开聊吧",
        "已連接 {name}，選個模型，趁熱開聊吧",
      )
    }"
    data-oauth-error="${
      t("Could not connect. Try again.", "连接失败，请重试。", "連接失敗，請重試。")
    }"
    data-sign-in="${t("Sign in", "登录", "登入")}"
    data-signing-in="${t("Signing in…", "登录中…", "登入中…")}"
    data-signed-in="${t("Signed in to Hearth", "已登录 Hearth", "已登入 Hearth")}"
    data-sign-out="${t("Sign out", "退出登录", "登出")}"
    data-sign-out-region="${t("Sign out of {region}", "退出{region}", "登出{region}")}"
    data-confirm-out="${t("Confirm sign out", "确认退出", "確認登出")}"
    data-signed-out="${t("Signed out on this device", "已退出本机登录", "已登出此裝置")}"
    data-edit="${t("Edit", "编辑", "編輯")}"
    data-delete="${t("Delete", "删除", "刪除")}"
    data-confirm-delete="${t("Confirm delete", "确认删除", "確認刪除")}"
    data-saving="${t("Saving…", "保存中…", "儲存中…")}"
    data-save="${t("Save", "保存", "儲存")}"
    data-key-label="${t("API key", "API 密钥", "API 金鑰")}"
    data-key-keep="${
      t("API key (leave blank to keep)", "API 密钥（留空保留原密钥）", "API 金鑰（留空保留原金鑰）")
    }"
    data-key-placeholder="${
      t("Paste your {name} API key", "粘贴 {name} API 密钥", "貼上 {name} API 金鑰")
    }"
    data-custom-key="${t("Paste your API key", "粘贴 API 密钥", "貼上 API 金鑰")}"
    data-save-error="${t("Could not save provider.", "保存失败，请重试。", "儲存失敗，請重試。")}"
    data-models-unit="${t("models", "个模型", "個模型")}"
    data-saved-toast="${t("API key saved", "API 已保存", "API 已儲存")}"
    data-deleted-toast="${t("Credential removed", "已移除凭据", "已移除憑證")}">
    <div class="provider-auth-header">
      <h3 class="settings-group-label">${t("Hearth account", "Hearth 账户", "Hearth 帳戶")}</h3>
      <button class="provider-auth-add-btn" id="hearthSignIn" type="button" aria-haspopup="dialog" aria-controls="hearthDialog">${
        t("Sign in to Hearth", "登录 Hearth", "登入 Hearth")
      }</button>
    </div>
    <div class="settings-card provider-auth-card" id="hearthAccountList" hidden></div>
    <div class="provider-auth-header">
      <h3 class="settings-group-label">${t("OAuth", "OAuth 授权", "OAuth 授權")}</h3>
      <span id="oauthPending" role="status" hidden>${
        t("Continue in browser…", "请在浏览器中授权…", "請在瀏覽器中授權…")
      }</span>
      <button class="provider-auth-add-btn" id="oauthConnect" type="button" aria-haspopup="dialog" aria-controls="oauthPicker">${
        renderUiIcon("add")
      }<span>${t("Add OAuth", "添加 OAuth", "新增 OAuth")}</span></button>
    </div>
    <div class="settings-card provider-auth-card" id="oauthAccountList" hidden></div>
    <dialog class="auth-dialog" id="oauthPicker" aria-labelledby="oauthPickerTitle">
      <div class="provider-picker-content">
        <div class="auth-heading">
          <h3 id="oauthPickerTitle">${t("Add OAuth", "添加 OAuth", "新增 OAuth")}</h3>
          <button class="icon-button" id="oauthPickerClose" type="button" aria-label="${copy.close}">${
            renderUiIcon("close")
          }</button>
        </div>
        <div class="provider-choices">
          <button type="button" class="provider-choice" data-oauth="chatgpt">ChatGPT</button>
          <div class="provider-choice-group oauth-regions" role="group" aria-label="MiniMax">
            <span>MiniMax</span>
            <button type="button" class="provider-auth-add-btn" data-oauth="minimax-cn">${
              t("China", "中国区", "中國區")
            }</button>
            <button type="button" class="provider-auth-add-btn" data-oauth="minimax">${
              t("Global", "国际区", "國際區")
            }</button>
          </div>
          <button type="button" class="provider-choice" data-oauth="huggingface">Hugging Face</button>
          <button type="button" class="provider-choice" data-oauth="openrouter">OpenRouter</button>
        </div>
      </div>
    </dialog>
    <div class="provider-auth-header">
      <h3 class="settings-group-label">${t("API Keys", "API 密钥", "API 金鑰")}</h3>
      <button class="provider-auth-add-btn" id="providerAuthAddBtn" type="button" aria-haspopup="dialog" aria-controls="providerPicker">${
        renderUiIcon("add")
      }<span>${t("Add API", "添加 API", "新增 API")}</span></button>
    </div>
    <dialog class="auth-dialog" id="oauthWelcome" aria-labelledby="oauthWelcomeTitle" aria-describedby="oauthPlanNote">
      <form method="dialog">
        <div class="auth-heading"><h3 id="oauthWelcomeTitle">${
          t("ChatGPT connected", "已连接 ChatGPT", "已連接 ChatGPT")
        }</h3></div>
        <p id="oauthPlanNote">${
          t(
            "Choose a ChatGPT model to use your plan. You can manage usage in ChatGPT settings. Your default model is unchanged",
            "选择 ChatGPT 下的模型会使用你的套餐额度。用量可在 ChatGPT 设置中管理。默认模型保持不变",
            "選擇 ChatGPT 下的模型會使用你的方案額度。用量可在 ChatGPT 設定中管理。預設模型保持不變",
          )
        }</p>
        <button class="primary-button" type="submit" autofocus>${
          t("Got it", "知道了", "知道了")
        }</button>
      </form>
    </dialog>
    <dialog class="auth-dialog" id="hearthDialog" aria-labelledby="hearthTitle" aria-describedby="hearthNote">
      <form id="hearthForm">
        <div class="auth-heading">
          <h3 id="hearthTitle">${t("Sign in to Hearth", "登录 Hearth", "登入 Hearth")}</h3>
          <button type="button" class="icon-button" id="hearthClose" aria-label="${copy.close}">${
            renderUiIcon("close")
          }</button>
        </div>
        <div class="auth-credentials">
          <div class="auth-field">
            <label for="hearthContact">${
              t("Email or phone", "邮箱或手机号", "電郵或手機號碼")
            }</label>
            <input id="hearthContact" type="text" placeholder=" " maxlength="254" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus />
          </div>
          <div class="auth-field">
            <label for="hearthPassword">${t("Password", "密码", "密碼")}</label>
            <input id="hearthPassword" type="password" placeholder=" " maxlength="128" autocomplete="current-password" autocapitalize="none" spellcheck="false" required />
            <button type="button" id="hearthReveal" aria-controls="hearthPassword"
              ${revealLabels}
              data-show-label="${t("Show password", "显示密码", "顯示密碼")}" data-hide-label="${
                t("Hide password", "隐藏密码", "隱藏密碼")
              }"></button>
          </div>
        </div>
        <p id="hearthNote">${
          t(
            "Uses your Hearth balance. CoBun does not save your password",
            "使用 Hearth 账户余额。CoBun 不保存密码",
            "使用 Hearth 帳戶餘額。CoBun 不儲存密碼",
          )
        }</p>
        <p class="provider-auth-feedback" id="hearthFeedback" role="alert" hidden></p>
        <button class="primary-button" id="hearthSubmit" type="submit" disabled>${
          t("Sign in", "登录", "登入")
        }</button>
      </form>
    </dialog>
    <div class="settings-card provider-auth-card provider-auth-list" id="providerAuthList" hidden></div>
    <dialog class="auth-dialog" id="providerPicker" aria-labelledby="providerPickerTitle">
      <div class="provider-picker-content">
        <div class="auth-heading">
          <h3 id="providerPickerTitle">${t("Add API", "添加 API", "新增 API")}</h3>
          <button class="icon-button" id="providerPickerClose" type="button" aria-label="${copy.close}">${
            renderUiIcon("close")
          }</button>
        </div>
        <div class="provider-choices" id="providerBuiltinChoices">
          ${
            providerPresets.map(preset =>
              providerChoice(preset.id, preset.name, preset.baseUrl, preset.requiresApiKey)
            ).join("")
          }
        </div>
        <div class="provider-choices">
          <div class="provider-choice-group" role="group" aria-labelledby="customProviderLabel">
            <span id="customProviderLabel">${t("Custom", "自定义", "自訂")}</span>
            ${
              providerChoice(
                "custom-openai",
                "OpenAI",
                "",
                true,
                t("OpenAI-compatible", "OpenAI 兼容接口", "OpenAI 相容介面"),
              )
            }
            ${
              providerChoice(
                "custom-anthropic",
                "Anthropic",
                "",
                true,
                t("Anthropic-compatible", "Anthropic 兼容接口", "Anthropic 相容介面"),
              )
            }
          </div>
        </div>
      </div>
    </dialog>
    <dialog class="auth-dialog" id="providerEditor" aria-labelledby="providerEditorTitle">
      <form id="providerAuthForm">
        <div class="auth-heading">
          <button class="icon-button" type="button" id="providerAuthBack" aria-label="${
            t("Back to providers", "返回服务商列表", "返回服務商清單")
          }">${t("Back", "返回", "返回")}</button>
          <button type="button" id="providerModelsBack" hidden>${
            renderUiIcon("back")
          }<span></span></button>
          <h3 id="providerEditorTitle"></h3>
          <button class="icon-button" type="button" id="providerAuthCancel" aria-label="${copy.close}">${
            renderUiIcon("close")
          }</button>
        </div>
        <div class="model-pages">
          <div class="auth-credentials" id="providerAuthBasic">
            <div class="auth-field" id="providerAuthNameField" hidden>
              <label for="providerAuthName">${t("Name", "名称", "名稱")}</label>
              <input id="providerAuthName" aria-errormessage="providerNameError" type="text" maxlength="80" autocomplete="off" spellcheck="false" placeholder=" " />
            </div>
            <p class="provider-auth-feedback" id="providerNameError" role="alert" hidden>${
              t(
                "This name is already in use. Choose another name.",
                "此名称已被使用，请换一个名称。",
                "此名稱已被使用，請換一個名稱。",
              )
            }</p>
            <div class="auth-field">
              <label id="providerAuthBaseUrlLabel" for="providerAuthBaseUrl">${
                t("Base URL", "接口地址", "介面位址")
              }</label>
              <span id="providerAuthFixedUrl" dir="ltr"></span>
              <input id="providerAuthBaseUrl" aria-labelledby="providerAuthBaseUrlLabel" type="url" maxlength="4096" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder=" " required />
            </div>
            <div class="auth-field" id="providerAuthKeyField">
              <label for="providerAuthKey" id="providerAuthKeyLabel"></label>
              <input id="providerAuthKey" type="password" maxlength="16384" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder=" " />
              <button id="providerAuthKeyToggle" type="button" aria-controls="providerAuthKey" ${revealLabels}
                data-show-label="${t("Show API key", "显示 API 密钥", "顯示 API 金鑰")}"
                data-hide-label="${t("Hide API key", "隐藏 API 密钥", "隱藏 API 金鑰")}"></button>
            </div>
            <div id="providerProtocol" class="settings-segmented segmented" role="group" aria-label="${
              t("API protocol", "API 协议", "API 協定")
            }" hidden>
              <button type="button" data-format="auto" aria-pressed="false">${
                t("Auto", "自动", "自動")
              }</button>
              <button type="button" data-format="chat-completions" aria-pressed="false">Chat Completions</button>
              <button type="button" data-format="responses" aria-pressed="false">Responses</button>
            </div>
          </div>
          <div id="providerAuthAdvanced" inert>
            <div id="providerAuthModelField">
              <div class="model-discovery">
                <svg viewBox="0 0 200 74" aria-hidden="true" fill="none" stroke="currentColor" stroke-width=".75">
                  ${
                    Array.from(
                      { length: 24 },
                      (_, i) =>
                        `<ellipse cx="${160 - i * 2.9}" cy="${
                          -5.5 + i * 3.7
                        }" rx="95" ry="42.5" transform="rotate(${-44 + i * 1.8} ${160 - i * 2.9} ${
                          -5.5 + i * 3.7
                        })"/>`,
                    ).join("")
                  }
                </svg>
                <button id="providerCatalog" type="button">
                  <strong>${t("Discover models", "自动获取模型", "自動取得模型")}</strong>
                  <small><span></span>${renderUiIcon("forward")}</small>
                </button>
                <label class="switch"><input id="providerAuto" type="checkbox" role="switch" aria-label="${
                  t("Discover models", "自动获取模型", "自動取得模型")
                }"/><span class="switch-track"></span></label>
              </div>
              <div class="model-list-heading">${
                t("Custom model IDs", "自定义模型 ID", "自訂模型 ID")
              }<span id="providerModelCount"></span></div>
              <div id="providerModelList" class="provider-model-scroll"></div>
              <div class="model-id-entry" hidden>
                <textarea id="providerAuthModel" rows="1" spellcheck="false" autocapitalize="none" autocomplete="off"
                  aria-label="${t("Model ID", "模型 ID", "模型 ID")}"
                  placeholder="${
                    t("Type or paste model IDs", "输入或粘贴多个模型 ID", "輸入或貼上多個模型 ID")
                  }"></textarea>
                <button type="button" aria-label="${t("Confirm ID", "确认模型 ID", "確認模型 ID")}">
                  <svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 5v7a3 3 0 0 1-3 3H4m5-5-5 5 5 5"/></svg>
                </button>
              </div>
              <button id="providerModelAdd" type="button">${renderUiIcon("add")}${
                t("Add model ID", "添加模型 ID", "新增模型 ID")
              }</button>
              <template id="providerModelRow"><div class="model-id-row">
                <button class="model-id-name" type="button"></button>
                <button class="model-id-remove" type="button" aria-label="${
                  t("Remove", "移除", "移除")
                }">${renderUiIcon("close")}</button>
              </div></template>
            </div>
            <div id="providerCatalogPage" hidden>
              <div class="model-catalog-tools">
                <span aria-live="polite"></span>
                <div class="model-catalog-search">
                  <button type="button" aria-label="${
                    t("Search models", "搜索模型", "搜尋模型")
                  }" aria-expanded="false">${renderUiIcon("search")}</button>
                  <input type="search" aria-label="${
                    t("Search models", "搜索模型", "搜尋模型")
                  }" placeholder="${t("Search models", "搜索模型", "搜尋模型")}" hidden/>
                </div>
              </div>
              <div id="providerCatalogResults" class="provider-model-scroll"></div>
            </div>
          </div>
        </div>
        <p class="provider-auth-feedback" id="providerAuthFeedback" role="alert" hidden></p>
        <div class="provider-auth-actions">
          ${advancedButton("providerAuthPage", "providerAuthAdvanced")}
          <button class="primary-button" id="providerAuthSave" type="submit">${
            t("Save", "保存", "儲存")
          }</button>
        </div>
      </form>
    </dialog>
  </section>`;

  const settingsSelect = (
    id: string,
    label: string,
    options = "",
  ) => `<div class="select-control field-select-control settings-select-control" data-select-control>
      <select class="native-select-proxy" id="${id}" tabindex="-1" aria-hidden="true" hidden${
        options ? "" : " disabled"
      }>${options}</select>
      <button class="select-trigger field-select-trigger settings-select" id="${id}Trigger" type="button" aria-label="${label}" aria-haspopup="listbox" aria-controls="${id}Menu" aria-expanded="false">
        <span class="select-value"></span>${renderUiIcon("down")}
      </button>
      <div class="select-menu field-select-menu settings-menu" id="${id}Menu" role="listbox" aria-label="${label}" hidden></div>
    </div>`;
  const mediaModel = (id: string, label: string, icon: UiIcon) =>
    row(
      label,
      t("Connect a compatible API above", "在上方添加支持生成的 API", "在上方新增支援生成的 API"),
      settingsSelect(id, label),
      { icon },
    );
  const models = apiKeysCard + card(
    t("Generation Models", "默认生成模型", "預設生成模型"),
    mediaModel("imageModel", t("Fallback image model", "备用图片模型", "備用圖片模型"), "image")
      + mediaModel(
        "videoModel",
        t("Fallback video model", "备用视频模型", "備用影片模型"),
        "video",
      ),
  );

  const searchAndAgent = card(
    t("Web Search", "联网搜索", "網路搜尋"),
    row(
      modeText(t("Search the web", "允许联网搜索", "允許網路搜尋"), copy.webSearch),
      modeText(
        t("Find up-to-date information when needed", "需要时查询最新信息", "需要時查詢最新資訊"),
        copy.webSearchDescription,
      ),
      toggle("searchEnabled", copy.webSearch),
      { icon: "compass" },
    )
      + `<div id="searchDependencies">${
        row(
          `<span id="searchProviderLabel">${copy.searchProvider}</span>`,
          modeText(
            t(
              "Choose how CoBun searches the web",
              "选择联网搜索使用的服务",
              "選擇網路搜尋使用的服務",
            ),
            t(
              "Uses the search configuration shared with the CLI",
              "与 CLI 共享搜索引擎配置",
              "與 CLI 共用搜尋引擎設定",
            ),
          ),
          settingsSelect(
            "searchProvider",
            copy.searchProvider,
            `          <option value="auto">Auto</option><option value="searxng">SearXNG</option><option value="tavily">Tavily</option>
          <option value="deepseek">DeepSeek ($0.00075/search)</option><option value="bing">Bing</option><option value="duckduckgo">DuckDuckGo</option>
        `,
          ),
          { icon: "search" },
        )
      }${
        row(
          `<label for="searchMax">${copy.searchResults}</label>`,
          "",
          '<input class="field-control settings-number" id="searchMax" type="number" min="1" max="20" />',
          { icon: "layers" },
        )
      }</div>`,
  ) + card(
    t("Agent Policy", "智能体策略", "智慧體策略"),
    row(
      copy.agentProfile,
      copy.agentProfileDescription,
      settingsSelect(
        "settingsAgentProfileSelect",
        copy.agentProfile,
        `<option value="">${copy.agentProfileAutomatic}</option>`,
      ),
      { icon: "run" },
    )
      + row(
        `<label for="agentMaxIterations">${copy.agentMaxIterations}</label>`,
        `<span id="agentMaxIterationsDescription">${copy.agentMaxIterationsDescription}</span>`,
        '<input class="field-control settings-number" id="agentMaxIterations" type="number" min="1" max="1000" step="20" value="200" inputmode="numeric" aria-describedby="agentMaxIterationsDescription" />',
        { icon: "gauge" },
      ),
    { taskOnly: true },
  );

  const security = card(
    t("Execution Isolation", "执行隔离", "執行隔離"),
    row(
      t("Process sandbox policy", "操作系统进程沙箱", "作業系統程序沙箱"),
      t(
        "Controls the isolation required for shell commands",
        "显示当前 Shell 命令的隔离策略",
        "顯示目前 Shell 指令的隔離策略",
      ),
      badge("—", "settingsSandboxPolicy"),
      { icon: "shield" },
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
        { icon: "commands" },
      )
      + `<p class="permission-summary settings-inset" id="permissionSummary" role="status" aria-live="polite">${copy.permissionGuardLabel}</p>`,
  ) + (desktop
    ? card(
      t("Embedded Browser Privacy", "内嵌浏览器隐私", "內建瀏覽器隱私"),
      row(
        t("Keep browser sign-in", "保留网页登录状态", "保留網頁登入狀態"),
        t(
          "Store cookies in an isolated CoBun browser profile (separate from Safari and your workspace). Off uses a private session",
          "使用独立隔离档案保存网页登录态（与 Safari 和 CoBun 工作区完全隔离）；关闭则为无痕会话",
          "使用獨立隔離檔案保存網頁登入態（與 Safari 和 CoBun 工作區完全隔離）；關閉則為無痕工作階段",
        ),
        toggle(
          "browserPersistentProfile",
          t("Keep browser sign-in", "保留网页登录状态", "保留網頁登入狀態"),
        ),
        { icon: "incognito" },
      )
        + row(
          t("Embedded browser data", "内嵌浏览器数据", "內建瀏覽器資料"),
          t(
            "Clear cookies, cache, and site storage saved by the embedded browser",
            "清除内嵌浏览器保存的 Cookie、缓存和站点本地存储",
            "清除內建瀏覽器保存的 Cookie、快取與站點本機儲存空間",
          ),
          `<button type="button" class="settings-badge settings-badge-btn" id="browserClearDataBtn" data-cleared="${
            t("Cleared", "已清除", "已清除")
          }">${t("Clear data", "清除数据", "清除資料")}</button>`,
          { icon: "delete" },
        ),
    )
    : "");

  const extensions = card(
    t("MCP Tool Services", "MCP 工具服务", "MCP 工具服務"),
    row(
      t("Configured services", "已配置的服务", "已設定的服務"),
      t(
        "Runtime configuration for this workspace",
        "显示此工作区的运行时配置",
        "顯示此工作區的執行階段設定",
      ),
      badge("—", "settingsMcpState"),
      { icon: "commands" },
    )
      + '<div id="settingsMcpServers"></div>',
  ) + card(
    t("Skills & Workflows", "Skills 与工作流", "Skills 與工作流"),
    row(
      copy.skills,
      `<code>~/.cobun/skills</code> · <code>.cobun/skills</code> · <code>.agents/skills</code>`,
      toggle("skillsEnabled", copy.skills),
      { icon: "package" },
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
                <label class="field-label" for="capabilityTemplateTrigger">${copy.capabilityTemplate}</label>
                ${
                  settingsSelect(
                    "capabilityTemplate",
                    copy.capabilityTemplate,
                    `
                  <option value="blank">${copy.templateBlank}</option>
                  <option value="review">${copy.templateReview}</option>
                  <option value="research">${copy.templateResearch}</option>
                  <option value="mcm">${copy.templateMcm}</option>
                `,
                  )
                }
                <div class="capability-skill-fields" id="capabilitySkillFields">
                  <label class="field-label" for="capabilityScopeTrigger">${copy.capabilityScope}</label>
                  ${
                    settingsSelect(
                      "capabilityScope",
                      copy.capabilityScope,
                      `
                    <option value="local">${copy.scopeLocal}</option>
                    <option value="versioned">${copy.scopeVersioned}</option>
                  `,
                    )
                  }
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
              <div class="skill-activation-row">
                <span class="skill-activation-label">${
                  t("Activation", "激活方式", "啟用方式")
                }</span>
                <div class="segmented" id="skillActivationSegments">
                  <button type="button" data-skill-activation="auto" aria-pressed="false">${copy.skillAuto}</button>
                  <button type="button" data-skill-activation="explicit" aria-pressed="false">${copy.skillExplicit}</button>
                </div>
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

  const shortcut = (label: string, key: string, taskOnly = false) =>
    row(
      label,
      "",
      `<kbd class="settings-key" data-primary-key="${key}">Ctrl ${key}</kbd>`,
      { taskOnly },
    );
  const about = card(
    t("About CoBun", "关于 CoBun", "關於 CoBun"),
    `<div class="settings-row">
      <div class="settings-about-brand">${renderCoBunMark("settings-mark")}
        <div class="settings-row-info"><h3 class="settings-row-title">${
          host !== "browser" ? "CoBun Desktop" : "CoBun"
        } · v${version}</h3>
        <p class="settings-row-desc">Apache-2.0${host !== "browser" ? ` · ${host}` : ""} · ${
          t("Local loopback", "仅监听本地回环", "僅監聽本機迴路")
        } 127.0.0.1</p></div>
      </div>${
        desktop || windowsUpdate
          ? `<button class="settings-badge settings-badge-btn" id="aboutUpdateBadge" type="button" aria-description="${
            t("Open software update settings", "前往软件更新设置", "前往軟體更新設定")
          }" hidden>${t("Up to date", "已是最新", "已是最新")}</button>`
          : ""
      }
    </div>`,
  ) + updates + card(
    t("Global Shortcuts", "快捷键", "快速鍵"),
    shortcut(
      modeText(
        copy.newTask,
        t("New task", "新建任务", "新增任務"),
      ),
      "N",
    )
      + shortcut(
        modeText(
          copy.searchChats,
          t("Open Commands & Skills", "打开命令与 Skills 面板", "開啟命令與 Skills 面板"),
        ),
        "K",
      )
      + shortcut(t("Toggle the left sidebar", "展开 / 折叠左侧导航栏", "展開／收合左側導覽列"), "B")
      + shortcut(
        t("Toggle the Task workbench", "展开 / 收起右侧工作台", "展開／收合右側工作臺"),
        "\\",
        true,
      )
      + shortcut(t("Open preferences", "打开偏好设置", "開啟偏好設定"), ","),
  );

  const restoreLabel = t("Restore", "恢复", "還原");
  const restoreProjectLabel = t("Restore project", "恢复项目", "還原專案");
  const restoreChatLabel = t("Restore chat", "恢复对话", "還原對話");
  const deleteProjectLabel = t("Remove from CoBun", "从 CoBun 移除", "從 CoBun 移除");
  const deleteChatLabel = t("Delete chat", "删除对话", "刪除對話");
  const confirmDeleteLabel = t("Confirm delete", "确认删除", "確認刪除");
  const untitledLabel = t("Untitled chat", "未命名对话", "未命名對話");
  const archived =
    `<div class="settings-archive-list" id="projectArchiveList" data-restore-short="${restoreLabel}" data-restore-project="${restoreProjectLabel}" data-restore-chat="${restoreChatLabel}" data-delete-project="${deleteProjectLabel}" data-delete-chat="${deleteChatLabel}" data-confirm-delete="${confirmDeleteLabel}" data-untitled="${untitledLabel}"><div class="settings-archive-rows" id="archivedChatRows"></div><div class="settings-archive-rows" id="projectArchiveRows"></div><p class="settings-archive-empty" id="projectArchiveEmpty">${
      t("No archived items.", "暂无已归档内容。", "暫無已封存項目。")
    }</p></div>`;

  const panes: Record<SettingsPane, string> = {
    settingsGeneral: general,
    settingsAppearance: appearance,
    settingsModels: models,
    settingsSearch: searchAndAgent,
    settingsCapabilities: extensions,
    settingsSecurity: security,
    settingsArchived: archived,
    settingsAbout: about,
  };
  const railBreaks = new Set<SettingsPane>(["settingsModels", "settingsArchived"]);
  const chatTitles: Partial<Record<SettingsPane, string>> = {
    settingsSearch: t("Web Search", "联网搜索", "網路搜尋"),
  };

  return `<button class="inspector-backdrop" id="inspectorBackdrop" type="button" aria-label="${copy.close}" tabindex="-1" hidden></button>
    <aside class="inspector" id="inspector" role="dialog" aria-modal="true" aria-label="${copy.settings}" aria-hidden="true" tabindex="-1" inert>
      <div class="settings-sheet" id="settingsPanel">
        <header class="inspector-header settings-head">
          <h2 id="settingsTitle">${titles.settingsGeneral}</h2>
          <button class="icon-button" id="inspectorClose" type="button" aria-label="${copy.close}">${
            renderUiIcon("close")
          }</button>
        </header>
        <aside class="settings-rail">
          <div class="settings-rail-title">${copy.settings}</div>
          <nav class="settings-index" role="tablist" aria-label="${copy.settingsSections}">
            ${
              (Object.keys(panes) as SettingsPane[]).map((
                id,
              ) => `${
                railBreaks.has(id)
                  ? '<div class="settings-rail-divider" role="separator" aria-hidden="true"></div>'
                  : ""
              }<button id="${id}Tab" type="button" role="tab" data-settings-target="${id}" aria-controls="${id}" aria-selected="${
                id === "settingsGeneral"
              }" tabindex="${id === "settingsGeneral" ? 0 : -1}">
              <svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">${
                paneIcons[id]
              }</svg><span${chatTitles[id] ? ` data-chat-title="${chatTitles[id]}"` : ""}>${
                titles[id]
              }</span>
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
