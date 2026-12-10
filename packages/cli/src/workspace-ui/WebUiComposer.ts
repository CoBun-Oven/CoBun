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
      <summary>${copy.queuedMessages} · <span id="queueCount">0</span></summary>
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
        <button class="composer-expand-btn" id="composerExpandButton" type="button" title="${
          t("Expand editor", "展开编辑框", "展開編輯框")
        }" aria-label="${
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
          <div class="select-control provider-control" data-select-control data-select-placement="top" title="${copy.provider}">
            <select class="native-select-proxy" id="providerSelect" aria-label="${copy.provider}" tabindex="-1" aria-hidden="true" hidden></select>
            <button class="select-trigger provider-select-trigger" id="providerSelectTrigger" type="button" aria-label="${copy.provider}" aria-haspopup="listbox" aria-controls="providerSelectMenu" aria-expanded="false">
              <span class="select-value">—</span>${renderUiIcon("down")}
            </button>
            <div class="select-menu provider-select-menu" id="providerSelectMenu" role="listbox" aria-label="${copy.provider}" hidden></div>
          </div>
          <div class="select-control model-control" data-select-control data-select-placement="top" title="${copy.model}">
            <select class="native-select-proxy" id="modelSelect" aria-label="${copy.model}" tabindex="-1" aria-hidden="true" hidden></select>
            <button class="select-trigger model-select-trigger" id="modelSelectTrigger" type="button" aria-label="${copy.model}" aria-haspopup="listbox" aria-controls="modelSelectMenu" aria-expanded="false">
              <span class="select-value">—</span>${renderUiIcon("down")}
            </button>
            <div class="select-menu model-select-menu" id="modelSelectMenu" role="listbox" aria-label="${copy.model}" hidden></div>
          </div>
          <div class="select-control composer-select-control" data-select-control data-select-placement="top">
            <select class="native-select-proxy" id="permissionSelect" aria-label="${copy.permission}" tabindex="-1" aria-hidden="true" hidden>
              <option value="strict">${copy.modeStrict}</option>
              <option value="normal">${copy.modeNormal}</option>
              <option value="auto">${copy.modeAuto}</option>
              <option value="plan">${copy.modePlan}</option>
            </select>
            <button class="select-trigger composer-select-trigger" id="permissionSelectTrigger" type="button" aria-label="${copy.permission}" aria-haspopup="listbox" aria-controls="permissionSelectMenu" aria-expanded="false">
              <span class="select-value">${copy.modeNormal}</span>${renderUiIcon("down")}
            </button>
            <div class="select-menu" id="permissionSelectMenu" role="listbox" aria-label="${copy.permission}" hidden></div>
          </div>
        </div>
        <div class="composer-tools">
          <button class="composer-chip" id="attachmentButton" title="${copy.attachImage}" type="button" aria-label="${copy.attachImage}">${
            renderUiIcon("add")
          }<span>${copy.attachments}</span><span class="context-chip-count" id="attachmentCount" aria-label="0" hidden>0</span></button>
          <button class="composer-chip" id="composerCommands" type="button" aria-label="${copy.commands}" title="${copy.commands}" aria-haspopup="dialog" aria-controls="commandPalette">/</button>
          <span class="composer-sep" aria-hidden="true"></span>
          <input id="attachmentInput" data-testid="attachment-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden />
          <button class="composer-chip" id="searchToggle" type="button" aria-label="${copy.webSearch}" aria-pressed="false" title="${copy.webSearch}"><svg class="ui-icon search-globe-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg><span>${copy.webSearch}</span></button>
          <button class="composer-chip" id="contextPickerButton" type="button" data-open-context aria-label="${copy.context}" aria-haspopup="dialog" aria-controls="contextPicker" aria-expanded="false">${
            renderUiIcon("context")
          }<span>${copy.context}</span><span class="context-chip-count" id="contextChipCount" aria-label="0" hidden>0</span></button>
        </div>
        <div class="composer-actions">
          <button class="queue-button is-secondary" id="queueButton" type="button" title="${copy.queueMessage} (Enter)" hidden>${copy.queueMessage}</button>
          <button class="queue-button is-steer" id="steerButton" type="button" title="${
            t("Steer now (⌘↵)", "立即引导 (⌘↵)", "立即引導 (⌘↵)")
          }" hidden>${t("Steer now", "立即引导", "立即引導")}</button>
          <button class="send-button" id="sendButton" data-testid="composer-send" type="submit" aria-label="${
            t("Send message", "发送消息", "傳送訊息")
          }"><span id="sendGlyph" aria-hidden="true">↑</span></button>
        </div>
      </div>
      <section class="context-picker" id="contextPicker" role="dialog" aria-label="${copy.contextPickerTitle}" aria-hidden="true" hidden>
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
          <span aria-hidden="true">⌕</span>
          <input id="contextSearch" type="search" maxlength="200" autocomplete="off" placeholder="${copy.contextPickerSearch}" aria-controls="contextResults" aria-autocomplete="list" />
          <kbd>Esc</kbd>
        </div>
        <div class="context-results" id="contextResults" role="listbox"></div>
        <p class="context-empty" id="contextEmpty" role="status">${copy.contextPickerEmpty}</p>
        <div class="context-picker-footer">
          <p class="context-picker-hint">${copy.contextPickerHint}</p>
          <button class="secondary-button" id="browserPreviewButton" type="button" aria-expanded="false" aria-controls="workbench">${
            renderUiIcon("panel")
          }<span>Safari</span></button>
        </div>
      </section>
    </form>
  </div>`;
}
