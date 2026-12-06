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
  desktop?: boolean;
  standaloneChat?: boolean;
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
  desktop = false,
  standaloneChat = false,
}: WebUiPageOptions): string {
  const projectArchive = projectArchiveMarkup(language);
  const t = (en: string, zh: string, tw: string) =>
    language === "en" ? en : language === "zh-TW" ? tw : zh;
  const copy = generalChat
    ? {
      ...COPY[language],
      emptyTitle: t("Let’s talk.", "今天想先聊什么？", "今天想先聊什麼？"),
      inputPlaceholder: t("Message CoBun…", "给 CoBun 发消息…", "給 CoBun 發訊息…"),
    }
    : COPY[language];
  const suggestions: Array<[UiIcon, string, string]> = generalChat ? [] : [
    ["review", copy.suggestionReview, copy.suggestionReviewBody],
    ["fix", copy.suggestionFix, copy.suggestionFixBody],
    ["explain", copy.suggestionExplain, copy.suggestionExplainBody],
    ["improve", copy.suggestionImprove, copy.suggestionImproveBody],
  ];

  const sidebar = `      <div class="brand-row">
        <button class="new-task-button" aria-keyshortcuts="Control+n Meta+n" id="newTaskButton" data-testid="new-chat" type="button">
          <span class="new-task-icon">${renderUiIcon("add")}</span>
          <span class="sr-only chat-label">${copy.newTask}</span><span class="sr-only task-label">${
            t("New task", "新任务", "新任務")
          }</span>
        </button>
        <button class="sidebar-collapse-button" id="sidebarCollapseButton" type="button" aria-label="${copy.collapseNavigation}" aria-controls="sidebar" aria-expanded="true" title="${copy.collapseNavigation}"><span class="sidebar-panel-icon">${
          renderUiIcon("panel")
        }</span><span class="sidebar-close-icon">${renderUiIcon("close")}</span></button>
      </div>

      <nav class="mode-switch" aria-label="${t("Mode", "模式", "模式")}">
        <button type="button" id="chatMode" aria-pressed="${generalChat}">Chat</button>
        <button type="button" id="taskMode" aria-pressed="${!generalChat}">Task</button>
      </nav>

      <div class="project-heading">
        <span class="task-label">${copy.projects}</span><span class="chat-label">${
          t("Recent chats", "最近对话", "最近對話")
        }</span>
        <button class="new-project-button" id="findConversation" type="button" aria-label="${copy.findConversation}" title="${copy.findConversation}" aria-haspopup="dialog" aria-controls="commandPalette">${
          renderUiIcon("search")
        }</button>
        <button class="new-project-button" id="newProjectButton" type="button" aria-label="${copy.newProject}" aria-haspopup="dialog" aria-controls="projectDialog" title="${copy.newProject}">${
          renderUiIcon("add")
        }</button>
      </div>
      <section class="project-section" id="projectSection" data-testid="active-project" aria-label="${copy.projects}">
        <div class="registered-project current-project-row"><button class="project-toggle" id="projectToggle" type="button" aria-expanded="true" aria-controls="projectChatBody">
          <span class="project-folder-icon">${renderUiIcon("folder")}</span>
          <span class="project-copy">
            <strong id="sidebarWorkspace">—</strong>
          </span>
          <span class="project-chat-count" id="projectChatCount" aria-label="0">0</span>
          <span class="project-toggle-chevron">${renderUiIcon("down")}</span>
        </button>
        ${projectArchive.currentAction}</div>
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
            <button class="archive-toggle" id="archiveToggle" type="button" aria-controls="archivedPanel" aria-expanded="false" hidden>
              ${renderUiIcon("archive")}<span>${copy.archivedTasks}</span><b id="archiveCount">0</b>
            </button>
            <section class="archived-panel" id="archivedPanel" aria-label="${copy.archivedTasks}" hidden>
              <div class="archived-sessions" id="archivedSessions"></div>
              <p class="session-list-empty" id="archivedEmpty">${copy.noArchivedTasks}</p>
            </section>
          </section>
        </div>
      </section>

      <section class="recent-projects-shell" id="recentProjectsShell" aria-label="${copy.recentProjects}" hidden>
        <div class="project-list" id="projectList" role="region" aria-label="${copy.recentProjects}" tabindex="0"></div>
      </section>

      ${projectArchive.list}
      <div class="sidebar-spacer"></div>
      <footer class="sidebar-footer">
        <button class="nav-button" aria-keyshortcuts="Control+k Meta+k" id="commandsButton" type="button" aria-label="${copy.commands}" aria-haspopup="dialog" aria-controls="commandPalette">${
          renderUiIcon("commands")
        }<span>${
          t("Commands & Skills", "命令与 Skills", "命令與 Skills")
        }</span><kbd data-primary-key="K">Ctrl K</kbd></button>
        <button class="nav-button" id="inspectorButton" type="button" aria-label="${copy.settings}" aria-controls="inspector" aria-expanded="false">${
          renderUiIcon("settings")
        }<span>${copy.settings}</span><kbd data-primary-key=",">Ctrl ,</kbd></button>
      </footer>`;

  const titlebar = `        <div class="topbar-start">
          <button class="icon-button mobile-menu" id="menuButton" type="button" aria-label="${copy.openNavigation}" aria-controls="sidebar" aria-expanded="false">${
            renderUiIcon("menu")
          }</button>
          <div class="workspace-heading">
            <span class="chat-brand chat-label">${
              renderCoBunMark("workspace-mark")
            }<strong>CoBun</strong></span>
            <details class="workspace-location" id="workspaceLocation">
              <summary title="${copy.projectPath}"><span id="workspacePath">CoBun</span>${
                renderUiIcon("down")
              }</summary>
              <div class="workspace-location-detail"><strong>${copy.projectPath}</strong><code id="workspaceFolder" dir="auto"></code></div>
            </details>
            <span class="task-label crumb-separator" aria-hidden="true">/</span>
            <strong class="task-label" id="workspaceName">CoBun</strong>
          </div>
        </div>
        <div class="topbar-actions">
          <details class="runtime-status" id="runtimeStatus">
            <summary class="context-meter" id="contextMeter">
              <span class="runtime-ready-dot" aria-hidden="true"></span>
              <span>${t("Local ready", "本地就绪", "本機就緒")}</span>
              <span class="runtime-context">· <strong id="contextPercent">0%</strong></span>
            </summary>
            <div class="runtime-popover">
              <p><span>${copy.model}</span><strong id="runtimeModel">—</strong></p>
              <p class="task-label"><span>${copy.permission}</span><strong id="runtimePermission">—</strong></p>
              <p><span>${copy.context}</span><strong id="runtimeContextUsage">—</strong></p>
              <button class="text-button task-label" id="openRuntimeActivity" type="button">${copy.activity}</button>
            </div>
          </details>
          <button class="connection-state" id="connectionState" type="button" aria-label="${copy.connected}. ${copy.retry}" title="${copy.retry}">
            <span class="connection-dot"></span>
            <span id="connectionLabel" role="status" aria-live="polite">${copy.connected}</span>
          </button>
    <button class="approval-jump" id="jumpApproval" aria-controls="approvalPanel" type="button" aria-label="${
      t("Review pending request", "查看待确认事项", "查看待確認事項")
    }" hidden>${t("Pending review", "待确认", "待確認")}</button>
          <nav class="workspace-tools" aria-label="${copy.details}">
            <button class="workspace-tool" id="tasksButton" title="${copy.inspectorTitle}" data-testid="tasks" type="button" aria-expanded="false" aria-controls="workbench">${
              renderUiIcon("tasks")
            }<span>${copy.inspectorTitle}</span></button>
          </nav>
        </div>`;

  const workspaceNotices = `      <div class="connection-help" id="connectionHelp" role="alert">
        <span class="connection-help-icon">!</span>
        <span><strong>${copy.connectionTitle}</strong><small>${copy.connectionBody}</small></span>
        <button type="button" id="retryConnection">${copy.retry}</button>
      </div>

      ${projectArchive.landing}
      <section id="taskLanding" aria-labelledby="taskLandingTitle" hidden>
        ${renderUiIcon("folder")}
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
            <button class="text-button" id="verificationResultButton" aria-controls="verificationList" type="button">${copy.verification} · <span id="resultVerification"></span></button>
          </div>
          <section class="empty-state" id="emptyState">
            <div class="empty-heading">${
              generalChat
                ? `<svg id="specimen-scene" class="welcome-specimens" viewBox="-118 -121 228 238" role="group" aria-label="${
                  t("CoBun interactive specimen boxes", "CoBun 标本盒", "CoBun 標本盒")
                }"></svg>`
                : renderCoBunMark("welcome-mark")
            }<h1>${copy.emptyTitle}</h1></div>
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
                    ) => `<button class="suggestion-card" type="button" data-suggestion="${index}" title="${body}">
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
          <button class="jump-earlier" id="jumpEarlier" type="button" aria-label="${copy.scrollEarlier}" title="${copy.scrollEarlier}">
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
      <span class="full-access-mark" aria-hidden="true">◆</span>
      <div class="full-access-copy">
        <h2 id="fullAccessTitle">${copy.fullAccessConfirmTitle}</h2>
        <p id="fullAccessBody">${copy.fullAccessConfirmBody}</p>
        <ul id="fullAccessDetails">
          <li>${copy.fullAccessConfirmScope}</li>
          <li>${copy.fullAccessConfirmGuards}</li>
          <li>${copy.fullAccessConfirmHost}</li>
        </ul>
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

  return renderDesktopLayout({
    documentLanguage: language === "zh" ? "zh-CN" : language,
    documentTitle: copy.documentTitle,
    version,
    mode: generalChat ? "chat" : "task",
    chatPath: encodeURIComponent(chatPath),
    desktop: String(desktop),
    standaloneChat: String(standaloneChat),
    closeLabel: copy.close,
    detailsLabel: copy.details,
    avatar: renderCoBunMark("message-mark"),
    sidebar,
    titlebar,
    workspaceNotices,
    conversation,
    workbench: renderWorkbench(copy, language, nativeBrowserAvailable, t),
    settings: renderWebUiSettings(copy, language, desktop, version, t),
    palette: renderCommandPaletteMarkup(copy),
    dialogs,
  });
}
