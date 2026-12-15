import type { ProviderFormPreset } from "../workspace-protocol/ProviderAuth.js";
import { renderDesktopLayout } from "./WebUiDesktopLayout.js";
import { renderComposer } from "./WebUiComposer.js";
import { projectArchiveMarkup } from "./WebUiProjectArchive.js";
import { renderUiIcon, type UiIcon } from "./WebUiIcon.js";
import { renderCommandPaletteMarkup } from "./WebUiClientPalette.js";
import { renderCoBunMark } from "./WebUiBrand.js";
import { renderWebUiSettings } from "./WebUiSettings.js";
import { COPY, type WebUiLanguage } from "./WebUiCopy.js";
import { renderWorkbench } from "./WebUiWorkbench.js";

/** Bootstrap values provided by the desktop or browser host. */
export interface WebUiPageOptions {
  language: WebUiLanguage;
  version: string;
  platform: NodeJS.Platform;
  nativeBrowserAvailable: boolean;
  autofocusComposer?: boolean;
  generalChat?: boolean;
  chatPath?: string;
  windowsUpdate?: boolean;
  windowsDesktop?: boolean;
  desktop?: boolean;
  standaloneChat?: boolean;
  providerPresets: readonly ProviderFormPreset[];
  savedLayout?: {
    sidebarWidth?: number;
    previewWidth?: number;
    handoffSidebarCollapsed?: boolean;
    handoffProjectExpanded?: boolean;
    handoffWorkbenchTab?: "changes" | "verification" | "run" | "browser";
  };
}

/** Renders the same application shell for the desktop window and the browser. */
export function renderWebUiPage({
  language,
  version,
  platform,
  nativeBrowserAvailable,
  autofocusComposer = true,
  generalChat = false,
  chatPath = "",
  windowsUpdate = false,
  windowsDesktop = false,
  desktop = false,
  standaloneChat = false,
  providerPresets,
  savedLayout,
}: WebUiPageOptions): string {
  const projectArchive = projectArchiveMarkup(language);
  const t = (en: string, zh: string, tw: string) =>
    language === "en" ? en : language === "zh-TW" ? tw : zh;
  const copy = generalChat
    ? {
      ...COPY[language],
      emptyTitle: t("Where shall we begin?", "先从哪个念头开始", "先從哪個念頭開始"),
      inputPlaceholder: t("Message CoBun…", "输入消息…", "輸入訊息…"),
    }
    : COPY[language];
  const suggestions: Array<[UiIcon, string, string]> = generalChat ? [] : [
    ["review", copy.suggestionReview, copy.suggestionReviewBody],
    ["fix", copy.suggestionFix, copy.suggestionFixBody],
    ["explain", copy.suggestionExplain, copy.suggestionExplainBody],
    ["improve", copy.suggestionImprove, copy.suggestionImproveBody],
  ];

  const sidebar = `      <div class="brand-row">
        <button class="sidebar-collapse-button" id="sidebarCollapseButton" type="button" aria-label="${copy.collapseNavigation}" aria-controls="sidebar" aria-expanded="true"><span class="sidebar-panel-icon">${
          renderUiIcon("panel")
        }</span></button>
        <button class="new-task-button" aria-keyshortcuts="Control+n Meta+n" id="newTaskButton" data-testid="new-chat" type="button">
          <span class="new-task-icon">${renderUiIcon("compose")}</span>
          <span class="sr-only chat-label">${copy.newTask}</span><span class="sr-only task-label">${
            t("New task", "新任务", "新任務")
          }</span>
        </button>
      </div>

      <nav class="mode-switch" aria-label="${t("Mode", "模式", "模式")}">
        <button type="button" id="chatMode" aria-pressed="${generalChat}">Chat</button>
        <button type="button" id="taskMode" aria-pressed="${!generalChat}">Task</button>
      </nav>

      <section class="pinned-section" id="pinnedSection" aria-label="${
        t("Pinned", "置顶", "釘選")
      }" data-pin-project="${t("Pin project", "置顶项目", "釘選專案")}" data-unpin-project="${
        t("Unpin project", "取消置顶项目", "取消釘選專案")
      }" data-unpin-chat="${t("Unpin", "取消置顶", "取消釘選")}" data-archive-project="${
        t("Archive project", "归档项目", "封存專案")
      }" data-new-chat="${
        t("New chat", "新建对话", "新增對話")
      }" data-untitled="${copy.untitledTask}" data-all-pinned="${
        t("All chats pinned", "聊天均已置顶", "對話均已釘選")
      }" hidden>
        <template id="sidebarPinFeedback">
          <span class="sidebar-pin-feedback" data-pin="${
            t("Release to pin", "松开置顶", "放開以釘選")
          }" data-unpin="${t("Release to unpin", "松开取消置顶", "放開以取消釘選")}">
            <span></span>
          </span>
        </template>
        <div class="project-heading">
          <button id="pinnedToggle" type="button" aria-expanded="true" aria-controls="pinnedSectionBody">${
            t("Pinned", "置顶", "釘選")
          }</button>
        </div>
        <div class="pinned-section-body" id="pinnedSectionBody"></div>
      </section>

      <div class="project-heading">
        <span class="task-label">${copy.projects}</span><span class="chat-label">${
          t("Recent chats", "最近对话", "最近對話")
        }</span>
        <button class="new-project-button" id="findConversation" data-chat-title="${copy.searchChats}" type="button" aria-label="${copy.findConversation}" aria-haspopup="dialog" aria-controls="commandPalette">${
          renderUiIcon("search")
        }</button>
        <button class="new-project-button" id="newProjectButton" type="button" aria-label="${copy.newProject}" aria-haspopup="dialog" aria-controls="projectDialog">${
          renderUiIcon("add")
        }</button>
      </div>
      <section class="project-section" id="projectSection" data-testid="active-project" aria-label="${copy.projects}">
        <div class="project-heading" id="standaloneTasksHeading">${
          t("Recent chats", "最近对话", "最近對話")
        }</div>
        <div class="registered-project current-project-row"><button class="project-toggle" id="projectToggle" type="button" aria-expanded="true" aria-controls="projectChatBody">
          <span class="project-folder-icon" aria-hidden="true"><span class="folder-state-closed">${
            renderUiIcon("folder")
          }</span><span class="folder-state-open">${renderUiIcon("folderOpen")}</span></span>
          <span class="project-copy">
            <strong id="sidebarWorkspace">—</strong>
          </span>
        </button>
        <button type="button" class="sidebar-new-chat" id="addCurrentChat" aria-label="${copy.newTask}">+</button>
        <button type="button" id="pinCurrentProject" class="registered-project-pin" hidden>${
          renderUiIcon("pin")
        }</button>${projectArchive.currentAction}</div>
        <div class="project-chat-body" id="projectChatBody" role="region" aria-label="${copy.recentTasks}" tabindex="0">
          <section class="recent-section" id="recentSection" aria-label="${copy.recentTasks}">
            <label class="session-search" id="sessionSearchField" hidden>
              <span class="sr-only">${copy.searchChats}</span>
              ${renderUiIcon("search")}
              <input id="sessionSearch" type="search" maxlength="160" autocomplete="off" spellcheck="false" placeholder="${copy.searchChats}" />
            </label>
            <div class="recent-sessions" id="recentSessions" data-testid="chat-list" aria-label="${copy.recentTasks}"></div>
            <p class="session-list-empty" id="recentEmpty">${copy.noRecentTasks}</p>
            <button class="session-show-more" id="sessionShowMore" type="button" hidden>${copy.showMoreChats}</button>
          </section>
        </div>
      </section>

      <section class="recent-projects-shell" id="recentProjectsShell" aria-label="${copy.recentProjects}" hidden>
        <div class="project-list" id="projectList" role="region" aria-label="${copy.recentProjects}" tabindex="0"></div>
      </section>
      <section class="project-section" id="standaloneSection" aria-labelledby="standaloneHeading" hidden>
        <div class="project-heading" id="standaloneHeading">${
          t("Recent chats", "最近对话", "最近對話")
        }</div>
        <div class="recent-section" id="standaloneBody">
          <div class="recent-sessions" id="standaloneSessions"></div>
          <button class="session-show-more" id="standaloneShowMore" type="button" hidden>${copy.showMoreChats}</button>
        </div>
      </section>
      <div class="sidebar-spacer"></div>
      <div class="standalone-drop" id="standaloneDrop" hidden>${
        t("Work without a project", "不在项目中工作", "不在專案中工作")
      }</div>
      <button class="drop-folder-hint task-label" id="dropFolderHint" type="button">${
        renderUiIcon("add")
      }<span>${t("Drop a local folder", "拖入本地文件夹", "拖入本機資料夾")}</span></button>
      <footer class="sidebar-footer">
        <button class="sidebar-update-row" id="sidebarUpdateRow" type="button" aria-live="polite" aria-description="${
          t("Open software update settings", "打开软件更新设置", "開啟軟體更新設定")
        }" hidden>
          <span class="sidebar-update-left">
            <svg class="sidebar-bun-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path class="s-bun-steam s-bun-steam-1" d="M9.2 5.4c0-1.1.9-1.6.9-2.6"/>
              <path class="s-bun-steam s-bun-steam-2" d="M14.6 5.4c0-1.1.9-1.6.9-2.6"/>
              <path class="s-bun-dome" d="M3.5 16.4C3.5 10.8 7.3 7.5 12 7.5s8.5 3.3 8.5 8.9c0 1.8-1.4 3-3.5 3H7c-2.1 0-3.5-1.2-3.5-3Z"/>
              <path class="s-bun-score" d="M8.7 11.1l2.1 2.3m2.7-2.5 2.1 2.3"/>
            </svg>
            <span class="sidebar-update-text" id="sidebarUpdateText">${
              t("Update ready", "新版本已出炉", "新版本已出爐")
            }</span>
          </span>
          <span class="sidebar-update-meta">
            <span id="sidebarUpdateVer"></span>
            <svg class="sidebar-update-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="M6 4.2 9.8 8 6 11.8"/></svg>
          </span>
        </button>
        <button class="nav-button task-label" aria-keyshortcuts="Control+k Meta+k" id="commandsButton" type="button" aria-label="${copy.commands}" aria-haspopup="dialog" aria-controls="commandPalette">${
          renderUiIcon("commands")
        }<span>${t("Commands & Skills", "命令与 Skills", "命令與 Skills")}</span></button>
        <button class="nav-button" id="inspectorButton" type="button" aria-keyshortcuts="Control+, Meta+," aria-label="${copy.settings}" aria-controls="inspector" aria-expanded="false">${
          renderUiIcon("settings")
        }<span>${copy.settings}</span></button>
      </footer>`;

  const titlebar = `        <div class="topbar-start">
          <button class="icon-button mobile-menu" id="menuButton" type="button" aria-label="${copy.openNavigation}" aria-controls="sidebar" aria-expanded="false">${
            renderUiIcon("panel")
          }</button>
          <div class="workspace-heading">
            <span class="chat-brand chat-label">${
              renderCoBunMark("workspace-mark")
            }<strong>CoBun</strong></span>
            <details class="workspace-location" id="workspaceLocation">
              <summary aria-label="${copy.projectPath}"><span id="workspacePath">CoBun</span>${
                renderUiIcon("down")
              }</summary>
              <div class="workspace-location-detail"><strong>${copy.projectPath}</strong><code id="workspaceFolder" dir="auto"></code></div>
            </details>
            <span class="task-label crumb-separator" aria-hidden="true">/</span>
            <strong class="task-label" id="workspaceName">CoBun</strong>
            <button class="runtime-pill forked-from-pill" id="forkedFromPill" type="button" hidden></button>
          </div>
        </div>
        <div class="topbar-actions">
          <button class="runtime-pill promote-pill" id="promoteTaskButton" type="button" aria-description="${
            t(
              "Move this conversation to Task without a project",
              "将当前对话转为 Task，不关联项目",
              "將目前對話轉為 Task，不關聯專案",
            )
          }" hidden><span>${
            t("Move to Task", "转为 Task", "轉為 Task")
          }</span><span aria-hidden="true">→</span></button>
          <span class="runtime-pill index-freshness-pill" id="indexFreshnessPill" role="status" aria-live="polite" hidden></span>
          <div class="select-control access-control task-label" data-select-control>
            <select class="native-select-proxy" id="permissionSelect" aria-label="${copy.permission}" tabindex="-1" aria-hidden="true" hidden>
              <option value="strict">${copy.modeStrict}</option>
              <option value="normal">${copy.modeNormal}</option>
              <option value="auto">${copy.modeAuto}</option>
              <option value="plan">${copy.modePlan}</option>
            </select>
            <button class="select-trigger" id="permissionSelectTrigger" type="button" aria-label="${copy.permission}" aria-haspopup="listbox" aria-controls="permissionSelectMenu" aria-expanded="false">
              <span class="access-icon" aria-hidden="true"></span>
              <span class="select-value">${copy.modeNormal}</span>
            </button>
            <div class="select-menu" id="permissionSelectMenu" role="listbox" aria-label="${copy.permission}" hidden></div>
          </div>
          <details class="runtime-status" id="runtimeStatus">
            <summary class="context-meter" id="contextMeter">
              <span class="heat-ticks" id="runtimeHeatTicks" aria-hidden="true"><i class="on"></i><i></i><i></i><i></i><i></i></span>
              <span class="runtime-context"><strong id="contextPercent">0%</strong></span>
            </summary>
            <div class="runtime-popover">
              <p><span>${copy.model}</span><strong id="runtimeModel">—</strong></p>
              <p class="task-label"><span>${copy.permission}</span><strong id="runtimePermission">—</strong></p>
              <p><span>${copy.context}</span><span class="oven-meter-wrap"><strong id="runtimeContextUsage" class="is-empty"></strong><span class="oven-meter" id="runtimeOvenMeter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span></span></p>
              <div id="runtimeSpecs" hidden></div>
              <p class="task-label" id="runtimeIndexRow" hidden><span>${
                t("Index", "索引", "索引")
              }</span><strong id="runtimeIndexState">—</strong></p>
              <button class="text-button" id="openContextDesk" type="button" aria-controls="workbench">${
                t("Manage context", "管理上下文", "管理上下文")
              }</button>
              <button class="text-button task-label" id="openRuntimeActivity" type="button">${copy.activity}</button>
            </div>
          </details>
          <button class="connection-state" id="connectionState" type="button" aria-label="${copy.connected}. ${copy.retry}">
            <span class="connection-dot"></span>
            <span id="connectionLabel" role="status" aria-live="polite">${copy.connected}</span>
          </button>
    <button class="approval-jump" id="jumpApproval" aria-controls="approvalPanel" type="button" aria-label="${
      t("Review pending request", "查看待确认事项", "查看待確認事項")
    }" hidden>${t("Pending review", "待确认", "待確認")}</button>
          <nav class="workspace-tools" aria-label="${copy.details}">
            <button class="workspace-tool" id="tasksButton" aria-label="${copy.inspectorTitle}" data-testid="tasks" type="button" aria-expanded="false" aria-controls="workbench">${
              renderUiIcon("panel")
            }<span>${copy.inspectorTitle}</span><span class="workspace-tool-badge" id="workbenchToggleBadge" hidden>0</span></button>
          </nav>
        </div>`;

  const workspaceNotices = `      <div class="connection-help" id="connectionHelp" role="alert">
        <span class="connection-help-icon">!</span>
        <span><strong>${copy.connectionTitle}</strong><small>${copy.connectionBody}</small></span>
        <button type="button" id="retryConnection">${copy.retry}</button>
      </div>

      ${projectArchive.landing}
      <section id="taskLanding" aria-labelledby="taskLandingTitle" hidden>
        <div class="task-landing-emblem" aria-hidden="true">
          <svg viewBox="0 0 112 88" width="112" height="88" fill="none">
            <ellipse class="tl-shadow" cx="56" cy="79" rx="38" ry="5.5"/>
            <path class="tl-back" d="M18 27a6 6 0 0 1 6-6h20.5a5 5 0 0 1 3.8 1.8l3.7 4.4A5 5 0 0 0 55.8 29H88a6 6 0 0 1 6 6v33a6 6 0 0 1-6 6H24a6 6 0 0 1-6-6V27Z"/>
            <rect class="tl-sheet" x="28" y="25" width="56" height="36" rx="4.5"/>
            <path class="tl-lines" d="M36 34h18m-18 6h28m-28 6h20"/>
            <path class="tl-front" d="M14 40.5A5.5 5.5 0 0 1 19.5 35h73a5.5 5.5 0 0 1 5.4 6.4l-4.2 27.2A6.5 6.5 0 0 1 87.3 74H24.7a6.5 6.5 0 0 1-6.4-5.4L14 40.5Z"/>
            <path class="tl-highlight" d="M20.5 36.5h71"/>
            <path class="tl-bun-dome" d="M47 59.8c0-5 3.6-8.2 9-8.2s9 3.2 9 8.2c0 1.8-1.4 3-3.6 3H50.6c-2.2 0-3.6-1.2-3.6-3Z"/>
            <path class="tl-bun-cut" d="M52.4 55.2l2.1 2.2m3.1-2.4 2.1 2.2"/>
          </svg>
        </div>
        <h1 id="taskLandingTitle" tabindex="-1">${
          t("Start with a folder", "从一个文件夹开始", "從一個資料夾開始")
        }</h1>
        <p>${
          t(
            "Choose the folder CoBun should work in.",
            "选择要交给 CoBun 处理的项目目录。",
            "選擇要交給 CoBun 處理的專案目錄。",
          )
        }</p>
        <button class="primary-button" type="button" id="openTaskFolder">${
          renderUiIcon("folder")
        }${copy.browseProject}</button>
      </section>`;

  const conversation = `        <div class="message-scroll" id="messageScroll">
          <div class="message-column" id="messages" role="log" aria-live="off" aria-relevant="additions" aria-label="${copy.messages}"></div>
    <section class="approval-panel" id="approvalPanel" tabindex="-1" role="region" aria-labelledby="approvalTitle" hidden>
      <div class="approval-panel-head">
        <span class="approval-mark" aria-hidden="true">!</span>
        <div>
          <span class="approval-eyebrow" id="approvalEyebrow" role="status">${copy.approvalEyebrow}</span>
          <strong id="approvalTitle"></strong>
        </div>
        <button class="diff-link" id="approvalDiffButton" type="button" aria-controls="changesPanel" hidden>${
          t("View diff", "查看差异", "查看差異")
        }</button>
      </div>
      <p class="approval-reason" id="approvalReason"></p>
      <div id="approvalInlinePreview"><pre class="approval-preview" id="approvalPreview" role="region" aria-labelledby="approvalTitle" tabindex="0" hidden></pre></div>
      <div class="approval-actions">
        <button class="approval-button is-deny" id="denyApprovalButton" type="button">${copy.approvalDeny}</button>
        <button class="approval-button is-approve" id="approveApprovalButton" type="button">${copy.approvalApprove}</button>
      </div>
    </section>
          <div class="review-results" id="reviewResults" hidden>
            <button class="text-button" id="changesButton" data-testid="changes" aria-controls="changesPanel" aria-expanded="false" type="button">${copy.changedFiles} · <span id="resultFileCount"></span></button>
            <button class="text-button" id="verificationResultButton" aria-controls="verificationPanel" aria-expanded="false" type="button">${copy.verification} · <span id="resultVerification"></span></button>
          </div>
          <section class="empty-state" id="emptyState">
            <div class="empty-heading"><svg id="specimen-scene" class="welcome-specimens" viewBox="-118 -121 228 238" role="group" aria-label="${
              t("CoBun interactive specimen boxes", "CoBun 标本盒", "CoBun 標本盒")
            }"></svg><div class="task-oven-scene" id="taskOvenScene" role="button" tabindex="0" aria-label="${
              t(
                "CoBun porcelain tabletop oven",
                "CoBun 暖瓷台式小烤箱",
                "CoBun 暖瓷桌上型小烤箱",
              )
            }"><svg class="task-oven-svg" viewBox="0 0 216 164" width="216" height="164" fill="none" aria-hidden="true"><defs><radialGradient id="oven-hearth-grad" cx="52%" cy="62%" r="64%"><stop offset="0%" stop-color="#f7ce8e" stop-opacity="0.72"/><stop offset="52%" stop-color="#d89248" stop-opacity="0.38"/><stop offset="100%" stop-color="#8c5324" stop-opacity="0.16"/></radialGradient><linearGradient id="oven-bun-grad" x1="25%" y1="8%" x2="82%" y2="95%"><stop offset="0%" stop-color="#ebb975"/><stop offset="56%" stop-color="#c9823d"/><stop offset="100%" stop-color="#965721"/></linearGradient><linearGradient id="oven-glass-glint" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#ffffff" stop-opacity="0.46"/><stop offset="48%" stop-color="#ffffff" stop-opacity="0.06"/><stop offset="100%" stop-color="#ffffff" stop-opacity="0"/></linearGradient><clipPath id="oven-window-clip"><polygon points="42.6,76.2 135.4,93.8 135.4,134.0 42.6,116.4"/></clipPath></defs><polygon class="iso-shadow" points="29,129 148,152 190,126 71,103"/><path class="oven-wisp oven-wisp-1" d="M98 42c0-5.5 3.2-7.5 3.2-13"/><path class="oven-wisp oven-wisp-2" d="M108 39c0-6 3.2-8.2 3.2-14.5"/><path class="oven-wisp oven-wisp-3" d="M118 44c0-5.2 3-7.2 3-12.5"/><g class="oven-ding-arcs"><path d="M184 30c4 2.5 6.5 6.5 7 11"/><path d="M188 26c5.5 3.4 8.8 8.8 9.5 14.8"/></g><path class="iso-foot" d="M39 125.5v4.6c0 1.2 2 1.8 4 1.2v-5Z"/><path class="iso-foot" d="M137 144v4.8c0 1.3 2.6 1.8 4.4 1v-5Z"/><path class="iso-foot" d="M174 127.5v4.2c1.8 0.5 3.6-0.3 3.6-1.5v-4.8Z"/><polygon class="iso-face-top" points="69,18 185,40 147,64 31,42"/><polygon class="iso-face-right" points="147,64 185,40 185,122 147,146"/><polygon class="iso-face-front" points="31,42 147,64 147,146 31,124"/><g class="iso-vents"><line x1="93" y1="39.5" x2="115" y2="43.7"/><line x1="99" y1="35.8" x2="121" y2="40.0"/><line x1="105" y1="32.1" x2="127" y2="36.3"/></g><g class="iso-louvers"><line x1="157" y1="92" x2="176" y2="80"/><line x1="157" y1="99.5" x2="176" y2="87.5"/><line x1="157" y1="107" x2="176" y2="95"/></g><line class="iso-hairline" x1="31" y1="61" x2="147" y2="83"/><g class="iso-dial iso-dial-temp"><ellipse cx="47.5" cy="54.6" rx="4.3" ry="4.6"/><line class="iso-dial-tick iso-temp-tick" x1="47.5" y1="54.6" x2="47.5" y2="51.2"/></g><g class="iso-dial iso-dial-active"><ellipse cx="62.5" cy="57.4" rx="4.3" ry="4.6"/><line class="iso-dial-tick iso-timer-tick" x1="62.5" y1="57.4" x2="64.8" y2="54.6"/></g><circle class="iso-pilot" cx="131.5" cy="70.5" r="2.5"/><line class="iso-handle" x1="45" y1="70.2" x2="133" y2="86.8"/><g clip-path="url(#oven-window-clip)"><polygon class="iso-cavity-bg" points="42.6,76.2 135.4,93.8 135.4,134.0 42.6,116.4"/><polygon class="iso-hearth-glow" points="42.6,76.2 135.4,93.8 135.4,134.0 42.6,116.4"/><polygon class="iso-cavity-wall" points="42.6,76.2 52.5,70.2 52.5,110.4 42.6,116.4"/><line class="iso-heater-tube" x1="51" y1="81.4" x2="129" y2="96.2"/><line class="iso-rack" x1="45" y1="109.2" x2="133" y2="125.9"/><g class="iso-bun-wrap"><g transform="translate(89, 113.5) skewY(10.7)"><ellipse class="iso-bun-shadow" cx="0" cy="4.2" rx="18" ry="2.2"/><path class="iso-bun-body" d="M-19.5 0.5C-19.5 -10.8 -11 -17.5 0 -17.5S19.5 -10.8 19.5 0.5C19.5 3.4 16.2 5 11.5 5H-11.5C-16.2 5 -19.5 3.4 -19.5 0.5Z"/><path class="iso-bun-cut" d="M-7.5 -10.8l4.5 5.6M1.8 -11.2l4.5 5.6"/></g></g><polygon class="iso-glass-glint" points="42.6,76.2 76,82.5 58,119.3 42.6,116.4"/></g><polygon class="iso-window-frame" points="42.6,76.2 135.4,93.8 135.4,134.0 42.6,116.4"/></svg></div><h1 id="emptyStateHeading" data-chat-title="${
              t("Where shall we begin?", "先从哪个念头开始", "先從哪個念頭開始")
            }" data-task-title="${COPY[language].emptyTitle}">${copy.emptyTitle}</h1></div>
            <div class="empty-composer-slot" id="emptyComposerSlot">
              ${renderComposer(copy, autofocusComposer, t, generalChat)}
            </div>
            <div class="suggestion-grid">
              ${
                suggestions
                  .map(
                    (
                      [icon, title, body],
                      index,
                    ) => `<button class="suggestion-card" type="button" data-suggestion="${index}">
                    <span class="suggestion-icon" aria-hidden="true">${renderUiIcon(icon)}</span>
                    <span class="suggestion-copy"><strong>${title}</strong><small>${body}</small></span>
                  </button>`,
                  )
                  .join("")
              }
            </div>
          </section>
        </div>

        <div class="message-navigation">
          <button class="jump-earlier" id="jumpEarlier" type="button" aria-label="${copy.scrollEarlier}">
            ${renderUiIcon("up")}<span>${copy.scrollEarlier}</span>
          </button>
          <button class="jump-bottom" id="jumpBottom" type="button" aria-label="${copy.scrollLatest}">${
            renderUiIcon("down")
          }</button>
        </div>
        <div class="composer-anchor" id="composerAnchor"></div>`;

  const dialogs = `  ${projectArchive.dialog}
  <div class="session-delete-dialog" id="sessionDeleteDialog" aria-hidden="true" hidden>
    <button class="session-delete-backdrop" id="sessionDeleteBackdrop" type="button" aria-label="${copy.cancel}" tabindex="-1"></button>
    <section class="session-delete-card" role="dialog" aria-modal="true" aria-labelledby="sessionDeleteTitle" aria-describedby="sessionDeleteBody">
      <span class="session-delete-mark" aria-hidden="true">!</span>
      <div class="session-delete-copy">
        <h2 id="sessionDeleteTitle">${copy.deleteChatTitle}</h2>
        <p id="sessionDeleteBody">${copy.deleteChatBody}</p>
        <strong id="sessionDeleteName"></strong>
      </div>
      <div class="session-delete-actions">
        <button class="session-delete-cancel" id="sessionDeleteCancel" type="button">${copy.cancel}</button>
        <button class="session-delete-confirm" id="sessionDeleteConfirm" type="button">${copy.delete}</button>
      </div>
    </section>
  </div>
  <div class="full-access-dialog" id="fullAccessDialog" aria-hidden="true" hidden>
    <button class="full-access-backdrop" id="fullAccessBackdrop" type="button" aria-label="${copy.cancel}" tabindex="-1"></button>
    <section class="full-access-card" role="alertdialog" aria-modal="true" aria-labelledby="fullAccessTitle" aria-describedby="fullAccessBody fullAccessDetails">
      <div class="full-access-copy">
        <h2 id="fullAccessTitle"><span class="full-access-mark" data-value="auto" aria-hidden="true"></span>${copy.fullAccessConfirmTitle}</h2>
        <p id="fullAccessBody">${copy.fullAccessConfirmBody}</p>
        <ul id="fullAccessDetails">
          <li>${renderUiIcon("folder")}<span>${copy.fullAccessConfirmGuards}</span></li>
          <li>${renderUiIcon("commands")}<span>${copy.fullAccessConfirmScope}</span></li>
          <li>${renderUiIcon("context")}<span>${copy.fullAccessConfirmHost}</span></li>
        </ul>
        <details id="fullAccessMore">
          <summary>${
            t("Runtime limits and redaction", "运行限制与脱敏说明", "執行限制與遮罩說明")
          }${renderUiIcon("down")}</summary>
          <p>${copy.fullAccessConfirmLimits}</p>
        </details>
      </div>
      <div class="full-access-actions">
        <button class="full-access-cancel" id="fullAccessCancel" type="button">${copy.cancel}</button>
        <button class="full-access-confirm" id="fullAccessConfirm" type="button">${copy.fullAccessConfirmAction}</button>
      </div>
    </section>
  </div>
  <div class="project-dialog" id="projectDialog" aria-hidden="true" hidden>
    <button class="project-dialog-backdrop" id="projectDialogBackdrop" type="button" aria-label="${copy.cancel}" tabindex="-1"></button>
    <section class="project-dialog-card" role="dialog" aria-modal="true" aria-labelledby="projectDialogTitle" aria-describedby="projectDialogBody">
      <div class="project-dialog-heading">
        <span class="project-dialog-mark">${renderUiIcon("folder")}</span>
        <div>
          <h2 id="projectDialogTitle">${copy.projectDialogTitle}</h2>
          <p id="projectDialogBody">${copy.projectDialogBody}</p>
        </div>
      </div>
      <div class="project-path-field">
        <label for="projectPathInput">${copy.projectPath}</label>
        <div class="project-path-control">
          <input id="projectPathInput" aria-describedby="projectPathMessage" type="text" maxlength="4096" autocomplete="off" spellcheck="false" placeholder="${
            platform === "win32"
              ? copy.projectPathPlaceholder
              : platform === "darwin"
              ? "/Users/me/Projects/cobun"
              : "/home/me/projects/cobun"
          }" />
          <button class="project-dialog-browse" id="projectDialogBrowse" type="button">${copy.browseProject}</button>
        </div>
      </div>
      <p id="projectPathMessage" class="project-path-message" role="alert"></p>
      <div class="project-dialog-actions">
        <button class="project-dialog-cancel" id="projectDialogCancel" type="button">${copy.cancel}</button>
        <button class="project-dialog-create" id="projectDialogCreate" type="button">${copy.createProject}</button>
      </div>
    </section>
  </div>`;

  const layoutDataParts: string[] = [];
  if (windowsDesktop) layoutDataParts.push('data-windows-desktop="true"');
  if (typeof savedLayout?.sidebarWidth === "number") {
    layoutDataParts.push(`data-saved-sidebar-width="${savedLayout.sidebarWidth}"`);
  }
  if (typeof savedLayout?.previewWidth === "number") {
    layoutDataParts.push(`data-saved-preview-width="${savedLayout.previewWidth}"`);
  }
  if (typeof savedLayout?.handoffSidebarCollapsed === "boolean") {
    layoutDataParts.push(
      `data-handoff-sidebar-collapsed="${String(savedLayout.handoffSidebarCollapsed)}"`,
    );
  }
  if (typeof savedLayout?.handoffProjectExpanded === "boolean") {
    layoutDataParts.push(
      `data-handoff-project-expanded="${String(savedLayout.handoffProjectExpanded)}"`,
    );
  }
  if (savedLayout?.handoffWorkbenchTab) {
    layoutDataParts.push(`data-handoff-workbench-tab="${savedLayout.handoffWorkbenchTab}"`);
  }
  const layoutDataAttrs = layoutDataParts.length ? ` ${layoutDataParts.join(" ")}` : "";
  const shellClasses = savedLayout?.handoffSidebarCollapsed ? " sidebar-collapsed" : "";
  const sidebarWidthValue = typeof savedLayout?.sidebarWidth === "number"
    ? String(savedLayout.sidebarWidth)
    : "228";

  return renderDesktopLayout({
    documentLanguage: language === "zh" ? "zh-CN" : language,
    documentTitle: copy.documentTitle,
    version,
    mode: generalChat ? "chat" : "task",
    chatPath: encodeURIComponent(chatPath),
    desktop: String(desktop || windowsDesktop),
    standaloneChat: String(standaloneChat),
    layoutDataAttrs,
    shellClasses,
    sidebarWidthValue,
    closeLabel: copy.close,
    detailsLabel: copy.details,
    avatar: renderCoBunMark("message-mark"),
    sidebar,
    windowControls: windowsDesktop
      ? `<div id="windowControls" hidden>
      <button type="button" id="windowMinimize" aria-label="${t("Minimize", "最小化", "最小化")}">
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1 6.5h10"/></svg>
      </button>
      <button type="button" id="windowMaximize" aria-label="${
        t("Maximize", "最大化", "最大化")
      }" data-restore="${t("Restore", "还原", "還原")}">
        <svg viewBox="0 0 12 12" aria-hidden="true"><path class="maximize" d="M1.5 1.5h9v9h-9z"/><path class="restore" d="M1.5 3.5h7v7h-7zM3.5 3.5v-2h7v7h-2"/></svg>
      </button>
      <button type="button" id="windowClose" aria-label="${copy.close}">
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="m1 1 10 10M1 11 11 1"/></svg>
      </button>
    </div>`
      : "",
    titlebar,
    workspaceNotices,
    conversation,
    workbench: renderWorkbench(copy, language, nativeBrowserAvailable, t),
    settings: renderWebUiSettings(
      copy,
      language,
      desktop,
      version,
      t,
      providerPresets,
      windowsUpdate,
      windowsDesktop,
    ),
    palette: renderCommandPaletteMarkup(copy),
    dialogs,
  });
}
