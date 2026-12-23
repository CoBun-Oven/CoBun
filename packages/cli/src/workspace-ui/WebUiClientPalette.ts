import { renderUiIcon } from "./WebUiIcon.js";

/** Render the keyboard and pointer controls shared by commands and project navigation. */
export function renderCommandPaletteMarkup(copy: {
  commands: string;
  commandSearch: string;
  commandHint: string;
  noCommands: string;
  close: string;
}): string {
  return `<div class="command-palette" id="commandPalette" aria-hidden="true" hidden>
    <button class="command-palette-backdrop" id="commandPaletteBackdrop" type="button" aria-label="${copy.close}" tabindex="-1"></button>
    <section class="command-palette-dialog" role="dialog" aria-modal="true" aria-labelledby="commandPaletteTitle">
      <h2 class="sr-only" id="commandPaletteTitle">${copy.commands}</h2>
      <div class="command-search">
        <span aria-hidden="true" class="command-search-lens">${renderUiIcon("search")}</span>
        <input id="commandSearch" type="search" role="combobox" aria-expanded="true" aria-label="${copy.commandSearch}" aria-controls="commandResults" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="${copy.commandSearch}" />
        <button id="commandPaletteClose" class="icon-button" type="button" aria-label="${copy.close}">${
          renderUiIcon("close")
        }</button>
      </div>
      <div class="command-results" id="commandResults" role="listbox" aria-labelledby="commandPaletteTitle"></div>
      <p class="command-empty" id="commandEmpty" role="status" data-default="${copy.noCommands}" hidden>${copy.noCommands}</p>
      <footer class="command-palette-footer">${copy.commandHint}</footer>
    </section>
  </div>`;
}

const paletteIcons = {
  chat: renderUiIcon("chat"),
  add: renderUiIcon("add"),
  tasks: renderUiIcon("tasks"),
  fork: renderUiIcon("fork"),
  restore: renderUiIcon("restore"),
  download: renderUiIcon("download"),
  folderOpen: renderUiIcon("folderOpen"),
  compose: renderUiIcon("compose"),
  diagnostics: renderUiIcon("diagnostics"),
  settings: renderUiIcon("settings"),
  reload: renderUiIcon("reload"),
  panel: renderUiIcon("panel"),
  context: renderUiIcon("context"),
  commands: renderUiIcon("commands"),
  package: renderUiIcon("package"),
  run: renderUiIcon("run"),
  folder: renderUiIcon("folder"),
  layers: renderUiIcon("layers"),
  shield: renderUiIcon("shield"),
  review: renderUiIcon("review"),
};

interface PaletteAction {
  icon: keyof typeof paletteIcons;
  current?: boolean;
  navigation?: "chat" | "project";
  label: string;
  detail?: string;
  keywords: string;
  idle?: boolean;
  run(): unknown;
}

interface PaletteHost {
  elements: {
    commandPalette: HTMLElement;
    commandSearch: HTMLInputElement;
    commandResults: HTMLElement;
    commandEmpty: HTMLElement;
  };
  state: { busy: boolean; skills?: unknown };
  copy: { action: string; noMatchingChats: string };
  icons: typeof paletteIcons;
  byId(id: string): HTMLElement;
  workspace(): string;
  stageCopy(english: string, simplified: string, traditional: string): string;
  buildPaletteActions(navigation: boolean): PaletteAction[];
  syncApplicationModalState(): void;
  onShortcutKeydown(target: HTMLElement, handle: (event: KeyboardEvent) => void): void;
  loadSkills(force: boolean): Promise<unknown>;
  showToast(message: string, kind: "error"): void;
}

/** Own the active option, search focus and keyboard shortcuts for both palette modes. */
function bindPaletteView(host: PaletteHost) {
  const { elements, state, copy, byId, stageCopy, syncApplicationModalState } = host;
  const {
    commandSearch: search,
    commandPalette: dialog,
    commandResults: results,
    commandEmpty: empty,
  } = elements;
  const title = byId("commandPaletteTitle");
  const footer = dialog.querySelector<HTMLElement>(".command-palette-footer")!;
  const hint = footer.textContent;
  const searchLabel = search.placeholder;
  const dialogLabel = title.textContent;
  let actions: PaletteAction[] = [];
  let rows: HTMLButtonElement[] = [];
  let selected = -1;
  let returnFocus: HTMLElement | null = null;
  let navigation = false;
  let opened = 0;

  function select(index: number, reveal = true): void {
    rows[selected]?.setAttribute("aria-selected", "false");
    const row = rows[index];
    if (!row || row.disabled) {
      selected = -1;
      search.removeAttribute("aria-activedescendant");
      return;
    }
    selected = index;
    row.setAttribute("aria-selected", "true");
    search.setAttribute("aria-activedescendant", row.id);
    if (reveal) row.scrollIntoView({ block: "nearest" });
  }

  function move(delta: 1 | -1, from = selected): void {
    for (let step = 1; step <= rows.length; step++) {
      const index = (from + step * delta + rows.length) % rows.length;
      if (!rows[index]!.disabled) return select(index);
    }
    select(-1);
  }

  function syncPaletteAvailability(): void {
    if (dialog.hidden) return;
    rows.forEach((button, index) => {
      button.disabled = Boolean(actions[index]?.idle && state.busy);
    });
    if (!rows[selected] || rows[selected]?.disabled) move(1);
  }

  function createGroup(kind: "chat" | "project"): HTMLElement {
    const container = document.createElement("div");
    container.className = "navigation-results-group";
    container.setAttribute("role", "group");
    const heading = document.createElement("div");
    heading.className = "navigation-results-heading";
    heading.id = "navigation-" + kind;
    heading.textContent = kind === "project"
      ? stageCopy("Projects", "项目", "專案")
      : document.body.dataset.mode === "chat"
      ? stageCopy("Recent chats", "最近对话", "最近對話")
      : stageCopy("Chats", "聊天", "對話") + " · " + host.workspace();
    container.setAttribute("aria-labelledby", heading.id);
    container.append(heading);
    return container;
  }

  function createRow(action: PaletteAction, index: number): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.id = "command-result-" + index;
    button.className = "command-result";
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", "false");
    if (action.current) button.setAttribute("aria-current", "page");
    button.disabled = Boolean(action.idle && state.busy);
    const icon = document.createElement("span");
    icon.className = "command-result-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = host.icons[action.icon];
    const body = document.createElement("span");
    body.className = "command-result-copy";
    const label = document.createElement("strong");
    label.textContent = action.label;
    const detail = document.createElement("small");
    detail.textContent = action.detail || copy.action;
    body.append(label, detail);
    button.append(icon, body);
    button.addEventListener("pointermove", (event) => {
      if (event.pointerType === "mouse" && !button.disabled && selected !== index)
        select(index, false);
    });
    button.addEventListener("click", () => execute(index));
    return button;
  }

  function render(preserve = false): void {
    const query = search.value.trim().toLocaleLowerCase();
    const terms = query ? query.split(/\s+/) : [];
    const previous = preserve ? actions[selected] : undefined;
    actions = host.buildPaletteActions(navigation).filter(action => {
      if (navigation && !action.navigation) return false;
      if (!terms.length) return true;
      const haystack = [action.label, action.detail, action.keywords].join(" ").toLocaleLowerCase();
      return terms.every(part => haystack.includes(part));
    });
    const content = document.createDocumentFragment();
    let container: DocumentFragment | HTMLElement = content;
    let kind: PaletteAction["navigation"];
    rows = actions.map((action, index) => {
      if (navigation && action.navigation && action.navigation !== kind) {
        kind = action.navigation;
        container = createGroup(kind);
        content.append(container);
      }
      const row = createRow(action, index);
      container.append(row);
      return row;
    });
    results.replaceChildren(content);
    empty.hidden = actions.length > 0;
    const current = previous
      ? actions.findIndex(item =>
        item.label === previous.label && item.keywords === previous.keywords
        && item.detail === previous.detail
      )
      : -1;
    selected = -1;
    if (current >= 0 && !rows[current]?.disabled) select(current);
    else {
      results.scrollTop = 0;
      move(1);
    }
  }

  function openCommandPalette(mode?: string, trigger?: HTMLElement): void {
    if (!dialog.hidden) return;
    const version = ++opened;
    const chat = document.body.dataset.mode === "chat";
    navigation = chat || mode === "navigation";
    const label = navigation
      ? byId("findConversation").getAttribute("aria-label") || searchLabel
      : searchLabel;
    dialog.classList.toggle("is-navigation", navigation);
    empty.textContent = chat
      ? copy.noMatchingChats
      : navigation
      ? stageCopy("No matching projects or chats", "没有匹配的项目或聊天", "沒有相符的專案或對話")
      : empty.dataset.default || "";
    footer.textContent = chat
      ? stageCopy(
        "↑↓ Select · Enter to open · Esc to close",
        "↑↓ 选择 · Enter 打开 · Esc 关闭",
        "↑↓ 選擇 · Enter 開啟 · Esc 關閉",
      )
      : hint;
    search.placeholder = label;
    search.setAttribute("aria-label", label);
    title.textContent = navigation ? label : dialogLabel;
    returnFocus = trigger
      ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    dialog.hidden = false;
    dialog.setAttribute("aria-hidden", "false");
    syncApplicationModalState();
    search.value = "";
    render();
    if (!navigation && !state.skills) {
      void host.loadSkills(false).then(() => {
        if (!dialog.hidden && version === opened) render(true);
      }).catch(() => {});
    }
    search.focus({ preventScroll: true });
  }

  function closeCommandPalette(): void {
    if (dialog.hidden) return;
    dialog.hidden = true;
    dialog.setAttribute("aria-hidden", "true");
    search.removeAttribute("aria-activedescendant");
    results.replaceChildren();
    rows = [];
    actions = [];
    selected = -1;
    syncApplicationModalState();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  function trapCommandPaletteFocus(event: KeyboardEvent): void {
    if (event.key !== "Tab" || dialog.hidden) return;
    event.preventDefault();
    const close = byId("commandPaletteClose");
    (document.activeElement === search ? close : search).focus();
  }

  async function execute(index: number): Promise<void> {
    const action = actions[index];
    if (!action || (action.idle && state.busy)) return;
    closeCommandPalette();
    try {
      await action.run();
    } catch (error) {
      host.showToast(error instanceof Error ? error.message : String(error), "error");
    }
  }

  search.addEventListener("input", () => render());
  host.onShortcutKeydown(search, (event) => {
    if (event.key === "ArrowDown") move(1);
    else if (event.key === "ArrowUp") move(-1, selected < 0 ? 0 : selected);
    else if (event.key === "Home") move(1, -1);
    else if (event.key === "End") move(-1, 0);
    else if (event.key === "Enter") void execute(selected);
    else if (event.key === "Escape") closeCommandPalette();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  return {
    openCommandPalette,
    closeCommandPalette,
    trapCommandPaletteFocus,
    syncPaletteAvailability,
  };
}

/** Assemble workspace actions without exposing application state to the list view. */
export const WEB_UI_CLIENT_PALETTE_SCRIPT = String.raw`
  function focusMessageComposer() {
    closeSidebar();
    if (elements.inspector.classList.contains('is-open')) setInspector(false);
    showConversation();
    elements.prompt.focus();
  }

  function setComposerValue(value) {
    elements.prompt.value = value;
    drafts.save(value);
    autoSizePrompt();
    updateSendButtonState();
    focusMessageComposer();
    closeSlashCommands();
  }

  function appendChatActions(actions, status, navigationPalette) {
    const session = status.session || {};
    for (const item of session.recent || []) {
      if (item.active && !navigationPalette) continue;
      actions.push({
        navigation: 'chat', current: item.active, icon: 'chat',
        label: item.title || copy.untitledTask,
        detail: navigationPalette
          ? [item.active ? stageCopy('Current chat', '当前聊天', '目前對話') : '', item.model, relativeSessionTime(item.updatedAt)].filter(Boolean).join(' · ')
          : copy.recentSession + ' · ' + workspaceName(status.workspace),
        keywords: 'session recent history ' + item.id + ' ' + (item.model || ''),
        idle: true,
        run: () => item.active ? focusMessageComposer() : updateSession({ action: 'resume', sessionId: item.id }),
      });
    }
  }

  function buildPaletteActions(navigationPalette) {
    if (document.body.dataset.mode === 'chat') {
      const chats = [];
      appendChatActions(chats, state.status || {}, navigationPalette);
      return chats;
    }
    const menuShortcut = (key) => appleKeyboard && document.body.dataset.desktop === 'true' ? '⌘' + key : controlShortcut(key);
    const snapshot = state.status;
    const actions = [
      { icon: 'add', label: language !== 'en' ? chinese('新建任务', '新增任務') : 'New task', detail: menuShortcut('N'), keywords: 'new session task', idle: true, run: () => requestNewTask() },
      ...(document.body.dataset.mode === 'task' ? [{ icon: 'tasks', label: stageCopy('Pause after first writer stage', '首阶段后暂停并行改进', '首階段後暫停平行改進'), detail: elements.parallelImproveButton.dataset.taskLabel, keywords: 'pause stage team 分阶段', idle: true, run: () => startTaskAction({ dataset: { taskAction: 'parallel-staged', taskLabel: elements.parallelImproveButton.dataset.taskLabel } }) }] : []),
      { icon: 'fork', label: language !== 'en' ? chinese('分支当前会话', '分支目前工作階段') : 'Fork conversation', detail: '/fork', keywords: 'fork branch session copy duplicate 分支', idle: true, run: () => updateSession({ action: 'fork' }) },
      ...(snapshot?.context?.revision ? [{ icon: 'restore', label: stageCopy('Compact conversation locally', '本地压缩会话', '本機壓縮對話'), detail: stageCopy('No model call', '无需调用模型', '無需呼叫模型'), keywords: 'compact history context 压缩 上下文 壓縮', idle: true, run: () => maintainRuntime(snapshot) }] : []),
      { icon: 'download', label: language !== 'en' ? chinese('导出 Markdown 对话记录', '匯出 Markdown 對話記錄') : 'Export Markdown transcript', detail: '/export', keywords: 'export markdown save transcript 导出 匯出', run: exportConversationMarkdown },
      { icon: 'folderOpen', label: language !== 'en' ? chinese('添加或创建项目', '加入或建立專案') : 'Add or create project', detail: language !== 'en' ? chinese('选择项目文件夹', '選擇專案資料夾') : 'Choose a project folder', keywords: 'add new open create project workspace folder', idle: true, run: () => pickProjectFolder() },
      { icon: 'compose', label: copy.focusComposer, detail: language !== 'en' ? chinese('发送消息', '傳送訊息') : 'Message CoBun', keywords: 'focus prompt message composer', run: focusMessageComposer },
      { icon: 'diagnostics', label: copy.openActivity, detail: language !== 'en' ? chinese('运行状态与工具', '執行狀態與工具') : 'Runtime and tools', keywords: 'activity details runtime tools', run: () => setInspector(true, 'activity') },
      { icon: 'settings', label: copy.openSettings, detail: menuShortcut(','), keywords: 'settings preferences configuration', run: () => setInspector(true, 'settings') },
      ...(document.getElementById('desktopUpdateSettings')
        ? [{
          icon: 'reload',
          label: stageCopy('Check for updates…', '检查桌面端更新…', '檢查桌面版更新…'),
          detail: stageCopy('Software updates', '软件更新', '軟體更新'),
          keywords: 'update desktop check version software 更新 检查更新 檢查更新 软件更新 軟體更新',
          run: () => window.dispatchEvent(new Event('cobun:show-update-settings')),
        }]
        : []),
      { icon: 'panel', label: language !== 'en' ? chinese('切换导航栏', '切換導覽列') : 'Toggle navigation', detail: menuShortcut('B'), keywords: 'toggle sidebar navigation focus', run: toggleNavigation },
      { icon: 'context', label: language !== 'en' ? chinese('添加文件上下文', '加入檔案上下文') : 'Add file context', detail: language !== 'en' ? chinese('搜索工作区文件', '搜尋工作區檔案') : 'Search workspace files', keywords: 'add context file', idle: true, run: openContextPicker },
    ];
    for (const preset of elements.reviewPresets.querySelectorAll('[data-review-preset]')) {
      actions.push({ icon: 'review', label: (language === 'en' ? 'Review' : chinese('审查', '審查')) + ' · ' + preset.textContent,
        detail: '/review ' + preset.dataset.reviewPreset, keywords: 'review project', idle: true,
        run: () => setComposerValue('/review ' + preset.dataset.reviewPreset) });
    }
    for (const definition of slashCommands) {
      actions.push({
        icon: 'commands',
        label: definition.command + (definition.usage ? ' ' + definition.usage : ''),
        detail: definition.description,
        keywords: 'slash command ' + definition.command + ' ' + definition.description,
        idle: true,
        run: () => setComposerValue(definition.command + (definition.usage ? ' ' : '')),
      });
    }
    const skillCatalog = state.skills || {};
    if (skillCatalog.enabled !== false && skillCatalog.maxActive !== 0) {
      for (const skill of skillCatalog.skills || []) {
        if (skill.disabled || skill.reviewStatus === 'draft') continue;
        actions.push({
          icon: 'package',
          label: '$' + skill.name,
          detail: skill.shortDescription || skill.description || skill.displayName || 'Skill',
          keywords: 'skill 技能 ' + skill.name + ' ' + (skill.displayName || '') + ' ' + (skill.description || ''),
          idle: true,
          run: () => setComposerValue(skill.defaultPrompt || ('$' + skill.name + ' ')),
        });
      }
    }
    for (const workflow of skillCatalog.workflows || []) {
      if (workflow.skillsUnavailable || (workflow.dependencyProblems && workflow.dependencyProblems.length)) continue;
      actions.push({
        icon: 'run',
        label: '/' + workflow.name,
        detail: workflow.description || stageCopy('Workflow', '工作流', '工作流程'),
        keywords: 'workflow 工作流 ' + workflow.name + ' ' + (workflow.description || ''),
        idle: true,
        run: () => setComposerValue('/' + workflow.name + ' '),
      });
    }
    const status = state.status || {};
    for (const button of elements.projectList.querySelectorAll('.registered-project-open[data-project-path]')) {
      actions.push({
        navigation: 'project', icon: 'folder', label: button.querySelector('strong').textContent, detail: button.dataset.projectPath,
        keywords: 'project workspace folder 项目 專案 ' + button.dataset.projectPath,
        idle: true, run: () => launchProject(button.dataset.projectPath, button),
      });
    }
    appendChatActions(actions, status, navigationPalette);
    for (const model of status.modelOptions || []) {
      if (model.id === (status.modelSelection || status.activeModel)) continue;
      actions.push({
        icon: 'layers',
        label: model.id === '__auto__' ? stageCopy('Auto', '自动', '自動') : modelPicker.displayName(model.id) || model.label,
        detail: copy.switchModel,
        keywords: 'model ' + model.id + ' ' + (model.label || ''),
        idle: true,
        run: () => applySettings({ model: model.id }),
      });
    }
    for (const mode of ['strict', 'normal', 'auto', 'plan']) {
      if (status.permissions && status.permissions.mode === mode) continue;
      actions.push({
        icon: 'shield',
        label: formatPermissionMode(mode),
        detail: copy.switchMode,
        keywords: 'permission mode security ' + mode,
        idle: true,
        run: () => requestPermissionMode(mode),
      });
    }
    return actions;
  }


  const { openCommandPalette, closeCommandPalette, trapCommandPaletteFocus, syncPaletteAvailability } =
    (${bindPaletteView.toString()})({
      elements, state, copy, byId, stageCopy, buildPaletteActions, loadSkills, showToast, onShortcutKeydown,
      syncApplicationModalState, workspace: () => workspaceName(state.status?.workspace),
      icons: ${JSON.stringify(paletteIcons)},
    });
`;
