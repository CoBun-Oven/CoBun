import { renderUiIcon } from "./WebUiIcon.js";
import type { WebUiCopy } from "./WebUiCopy.js";

/** Shared input and controls for Chat and Task. */
export function renderComposer(
  copy: WebUiCopy,
  autofocus: boolean,
  t: (en: string, zh: string, tw: string) => string,
  generalChat: boolean,
): string {
  return `<div class="composer-dock" id="composerDock">
    <div class="turn-status" id="turnStatus" role="status" aria-live="polite"></div>

    <details class="prompt-queue" id="promptQueue" aria-label="${copy.queuedMessages}" hidden>
      <summary><span>${copy.queuedMessages}</span><span id="queueCount">0</span></summary>
      <div class="prompt-queue-header"><button id="clearQueueButton" type="button">${copy.clearQueue}</button></div>
      <div class="prompt-queue-list" id="promptQueueList"></div>
    </details>

    <div class="task-workspace-bar" id="taskWorkspaceBar">
      <button class="task-workspace-trigger" id="taskWorkspaceTrigger" type="button" aria-haspopup="dialog" aria-controls="taskWorkspaceMenu" aria-expanded="false">
        ${renderUiIcon("folder")}
        <span class="task-workspace-label" id="taskWorkspaceLabel">${
          t("Work without a project", "不在项目中工作", "不在專案中工作")
        }</span>
        ${renderUiIcon("down")}
      </button>
      <section class="task-workspace-menu" id="taskWorkspaceMenu" role="dialog" aria-label="${copy.projects}" aria-hidden="true" hidden>
        <div class="task-workspace-search">
          <span aria-hidden="true">⌕</span>
          <input id="taskWorkspaceSearch" type="search" maxlength="200" autocomplete="off" placeholder="${
            t("Search projects…", "搜索项目…", "搜尋專案…")
          }" />
        </div>
        <div class="task-workspace-list" id="taskWorkspaceList" role="listbox"></div>
        <div class="task-workspace-actions">
          <button class="task-workspace-action" id="taskWorkspaceOpenFolder" type="button">
            ${renderUiIcon("add")}<span>${
              t("Open or create project", "新建或打开项目", "新建或開啟專案")
            }</span>
          </button>
          <button class="task-workspace-action" id="taskWorkspaceNone" type="button" aria-pressed="false">
            ${renderUiIcon("close")}<span>${
              t("Work without a project", "不在项目中工作", "不在專案中工作")
            }</span>
          </button>
        </div>
      </section>
    </div>

    <form class="composer" id="composer">
      <div class="paste-preview-popover" id="pastePreviewPopover" role="dialog" aria-label="${
        t("Pasted text preview", "粘贴文本预览", "貼上文字預覽")
      }" hidden>
        <div class="paste-preview-head">
          <span class="paste-preview-title" id="pastePreviewTitle">${
            t("Pasted text", "粘贴文本", "貼上文字")
          }</span>
          <div class="paste-preview-actions">
            <button class="secondary-button paste-preview-btn" id="pastePreviewRestore" type="button">${
              t("Restore to input", "还原到输入框", "還原至輸入框")
            }</button>
            <button class="secondary-button paste-preview-btn" id="pastePreviewClose" type="button">${copy.close}</button>
          </div>
        </div>
        <pre class="paste-preview-body" id="pastePreviewBody"></pre>
      </div>
      <div class="pasted-chips" id="pastedChips" hidden></div>
      <label class="sr-only" for="prompt">${copy.inputLabel}</label>
      <div class="composer-input-wrap">
        <textarea id="prompt" data-testid="composer-input" rows="1" maxlength="100000" autocomplete="off"${
          autofocus ? " autofocus" : ""
        } data-chat-placeholder="${
          t("Message…", "输入消息…", "輸入訊息…")
        }" data-task-no-project-placeholder="${
          t("Ask CoBun to help with a task…", "向 CoBun 下达任务…", "向 CoBun 下達任務…")
        }" data-task-placeholder="${
          t(
            "Ask CoBun…",
            "输入任务指令…",
            "輸入任務指令…",
          )
        }" placeholder="${
          generalChat ? t("Message…", "输入消息…", "輸入訊息…") : copy.inputPlaceholder
        }" aria-autocomplete="list" aria-controls="slashCommandResults" aria-expanded="false"></textarea>
        <button class="composer-expand-btn" id="composerExpandButton" type="button" aria-label="${
          t("Expand editor", "展开编辑框", "展開編輯框")
        }" aria-pressed="false" hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>
        </button>
      </div>
      <section class="slash-command-menu" id="slashCommandMenu" aria-label="${copy.slashCommands}" aria-hidden="true" hidden>
        <div class="slash-command-heading"><strong>${copy.slashCommands}</strong><span>/</span></div>
        <div class="slash-command-results" id="slashCommandResults" role="listbox"></div>
        <p class="slash-command-empty" id="slashCommandEmpty" role="status" hidden>${copy.slashCommandEmpty}</p>
      </section>
      <section class="attachment-shelf" id="attachmentShelf" aria-label="${copy.attachments}" hidden>
        <div class="attachment-list" id="attachmentList"></div>
      </section>
      <div class="composer-toolbar">
        <div class="composer-models" role="group" aria-label="${copy.model}">
          <select id="providerSelect" aria-label="${copy.provider}" hidden></select>
          <select id="modelSelect" aria-label="${copy.model}" hidden></select>
          <button type="button" id="modelSelectTrigger" aria-label="${copy.model}" aria-haspopup="dialog" aria-controls="modelPicker" aria-expanded="false">—</button>
          <div class="select-control effort-control" data-select-control data-select-placement="top" data-select-align="end" hidden>
            <select id="effortSelect" aria-label="${
              t("Thinking effort", "思考强度", "思考強度")
            }" hidden></select>
            <button type="button" class="select-trigger" id="effortSelectTrigger" aria-label="${
              t("Thinking effort", "思考强度", "思考強度")
            }" aria-haspopup="listbox" aria-controls="effortSelectMenu" aria-expanded="false">
              ${renderUiIcon("effort")}<span class="select-value"></span>
            </button>
            <div id="effortSelectMenu" class="select-menu" role="listbox" aria-label="${
              t("Thinking effort", "思考强度", "思考強度")
            }" hidden></div>
          </div>
        </div>
        <div class="composer-tools">
          <button class="composer-chip" id="attachmentButton" type="button" aria-label="${copy.attachImage}">${
            renderUiIcon("add")
          }<span>${copy.attachments}</span><span class="context-chip-count" id="attachmentCount" aria-label="0" hidden>0</span></button>
          <button class="composer-chip task-label" id="composerCommands" type="button" aria-label="${copy.commands}" aria-haspopup="dialog" aria-controls="commandPalette">/</button>
          <span class="composer-sep" aria-hidden="true"></span>
          <input id="attachmentInput" data-testid="attachment-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden />
          <button class="composer-chip" id="searchToggle" type="button" aria-label="${copy.webSearch}" aria-pressed="false"><svg class="ui-icon search-globe-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg><span>${copy.webSearch}</span></button>
          <button class="composer-chip" id="contextPickerButton" type="button" data-open-context aria-label="${copy.context}" aria-haspopup="dialog" aria-controls="contextPicker" aria-expanded="false">${
            renderUiIcon("context")
          }<span>${copy.context}</span><span class="context-chip-count" id="contextChipCount" aria-label="0" hidden>0</span></button>
        </div>
        <div class="composer-actions">
          <button class="queue-button is-secondary" id="queueButton" type="button" aria-description="${copy.queueMessage} (Enter)" hidden>${copy.queueMessage}</button>
          <button class="queue-button is-steer" id="steerButton" type="button" aria-description="${
            t("Steer now (⌘↵)", "立即引导 (⌘↵)", "立即引導 (⌘↵)")
          }" hidden>${t("Steer now", "立即引导", "立即引導")}</button>
          <button id="connectModel" type="button" hidden aria-haspopup="dialog" data-connect="${
            t("Connect model", "连接模型", "連接模型")
          }" data-choose="${t("Choose model", "选择模型", "選擇模型")}"></button>
          <button class="send-button" id="sendButton" data-testid="composer-send" type="submit" aria-label="${
            t("Send message", "发送消息", "傳送訊息")
          }"><span id="sendGlyph" aria-hidden="true">↑</span></button>
        </div>
      </div>
      <section class="context-picker" id="contextPicker" role="dialog" aria-label="${copy.contextPickerTitle}" aria-hidden="true" hidden>
        <div class="desk-tasks task-label">
          <button type="button" data-desk-action="buildPlanButton">${
            renderUiIcon("tasks")
          }${copy.buildPlan}</button>
          <button type="button" data-desk-action="parallelImproveButton">${
            renderUiIcon("improve")
          }${copy.parallelImprove}</button>
        </div>
        <div class="context-picker-header">
          <span class="context-picker-icon" aria-hidden="true">${renderUiIcon("context")}</span>
          <strong>${copy.contextPickerTitle}</strong>
          <button class="context-picker-close" id="contextPickerClose" type="button" aria-label="${copy.close}">${
            renderUiIcon("close")
          }</button>
        </div>
        <section class="context-shelf" id="contextShelf" aria-label="${copy.activeContext}" hidden>
          <div class="context-shelf-header">
            <span>${renderUiIcon("context")}<strong>${copy.activeContext}</strong></span>
            <button id="clearContextButton" type="button">${copy.clearContext}</button>
          </div>
          <div class="context-file-list" id="contextFileList"></div>
        </section>
        <label class="sr-only" for="contextSearch">${copy.contextPickerSearch}</label>
        <div class="context-picker-search">
          <span class="context-picker-search-icon" aria-hidden="true">${
            renderUiIcon("search")
          }</span>
          <input id="contextSearch" type="search" maxlength="200" autocomplete="off" placeholder="${copy.contextPickerSearch}" aria-controls="contextResults" aria-autocomplete="list" />
          <kbd>Esc</kbd>
        </div>
        <div class="context-results" id="contextResults" role="listbox"></div>
        <p class="context-empty" id="contextEmpty" role="status">${copy.contextPickerEmpty}</p>
        <div class="context-picker-footer">
          <p class="context-picker-hint">${copy.contextPickerHint}</p>
          <button id="browserPreviewButton" type="button" aria-expanded="false" aria-controls="browserPreviewPanel">
            ${renderUiIcon("compass")}
            <span class="preview-open-label">${t("Open browser", "打开浏览器", "開啟瀏覽器")}</span>
            <span class="preview-hide-label">${t("Hide browser", "收起浏览器", "收合瀏覽器")}</span>
          </button>
        </div>
      </section>
    </form>
    <dialog id="modelPicker" aria-label="${
      t("Choose a provider and model", "选择供应商和模型", "選擇供應商與模型")
    }" tabindex="-1">
<div id="mp-veil"></div><div id="mp-space">
<div role="group" aria-label="${t("Provider", "供应商", "供應商")}" id="mp-brands"></div>
<div id="mp-deck">
<div id="mp-finder" class="paper" role="search">
  <div id="mp-query" hidden><input aria-label="${
    t("Search models", "搜索模型", "搜尋模型")
  }" id="mp-filter" type="search" spellcheck="false" autocomplete="off">
  <button type="button" id="mp-clear" aria-label="${
    t("Clear search", "清除搜索", "清除搜尋")
  }" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg></button></div>
  <button type="button" id="mp-lens" aria-label="${
    t("Search models", "搜索模型", "搜尋模型")
  }" aria-expanded="false" aria-controls="mp-query"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 4.7 4.7"/></svg></button>
</div>
<div id="mp-stream" role="group" aria-label="${
  t("Models", "模型", "模型")
}" tabindex="-1"><div id="mp-cards"></div></div>
<div class="sr-only" role="status" id="mp-summary"></div>
<div id="mp-media" role="group" aria-label="${t("Generation models", "生成模型", "生成模型")}">
<button type="button" class="paper" id="mp-image" aria-controls="mp-cards" aria-pressed="false" aria-label="${
  t("Image", "图片", "圖片")
}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.75" y="3.75" width="18.5" height="16.5" rx="3"/><circle cx="15.75" cy="8.75" r="1.5" fill="currentColor" stroke="none"/><path d="m3 17 5.5-5.5 4.5 4.5 3.25-3.25 4.75 4.75"/></svg></button>
<button type="button" class="paper" id="mp-video" aria-controls="mp-cards" aria-pressed="false" aria-label="${
  t("Video", "视频", "影片")
}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5.25" width="13.5" height="13.5" rx="3"/><path d="m16 10 5.5-3.5v11L16 14"/></svg></button>
</div>
</div></div></dialog>
<template id="mp-noResults"><div class="paper" id="mp-empty">${
  t("No matching models", "没有匹配的模型", "沒有符合的模型")
}<button id="mp-reset">${t("Clear search", "清除搜索", "清除搜尋")}</button></div></template>
  </div>`;
}
