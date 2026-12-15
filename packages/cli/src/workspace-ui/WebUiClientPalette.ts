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
        <span aria-hidden="true" class="command-search-glyph">⌘</span>
        <span aria-hidden="true" class="command-search-lens">${renderUiIcon("search")}</span>
        <input id="commandSearch" type="search" aria-label="${copy.commandSearch}" aria-controls="commandResults" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="${copy.commandSearch}" />
        <button id="commandPaletteClose" class="icon-button" type="button" aria-label="${copy.close}">${
          renderUiIcon("close")
        }</button>
      </div>
      <div class="command-results" id="commandResults" role="listbox"></div>
      <p class="command-empty" id="commandEmpty" data-default="${copy.noCommands}" hidden>${copy.noCommands}</p>
      <footer class="command-palette-footer">${copy.commandHint}</footer>
    </section>
  </div>`;
}

function paletteMatches(
  action: { label: string; detail: string; keywords: string },
  query: string,
): boolean {
  if (!query) return true;
  const haystack = (action.label + " " + action.detail + " " + action.keywords).toLocaleLowerCase();
  return query.split(/\s+/).every((part) => haystack.includes(part));
}

/** Searchable command palette for workspace, model, mode, and session actions. */
export const WEB_UI_CLIENT_PALETTE_SCRIPT = String
  .raw`  const paletteMatches = ${paletteMatches.toString()};
  let paletteActions = [];
  let paletteSelection = 0;
  let paletteReturnFocus = null;
  let navigationPalette = false;
  const paletteFooter = elements.commandPalette.querySelector('.command-palette-footer');
  const commandHint = paletteFooter.textContent;
  const commandSearchLabel = elements.commandSearch.placeholder;
  const commandDialogLabel = byId('commandPaletteTitle').textContent;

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

  function appendChatActions(actions, status) {
    const session = status.session || {};
    for (const item of session.recent || []) {
      if (item.active && !navigationPalette) continue;
      actions.push({
        navigation: 'chat', current: item.active, icon: '○',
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

  function buildPaletteActions() {
    if (document.body.dataset.mode === 'chat') {
      const chats = [];
      appendChatActions(chats, state.status || {});
      return chats;
    }
    const menuShortcut = (key) => appleKeyboard && document.body.dataset.desktop === 'true' ? '⌘' + key : controlShortcut(key);
    const snapshot = state.status;
    const actions = [
      { icon: '+', label: language !== 'en' ? chinese('新建任务', '新增任務') : 'New task', detail: menuShortcut('N'), keywords: 'new session task', idle: true, run: () => requestNewTask() },
      ...(document.body.dataset.mode === 'task' ? [{ icon: 'Ⅱ', label: stageCopy('Pause after first writer stage', '首阶段后暂停并行改进', '首階段後暫停平行改進'), detail: elements.parallelImproveButton.dataset.taskLabel, keywords: 'pause stage team 分阶段', idle: true, run: () => startTaskAction({ dataset: { taskAction: 'parallel-staged', taskLabel: elements.parallelImproveButton.dataset.taskLabel } }) }] : []),
      { icon: '⑂', label: language !== 'en' ? chinese('分支当前会话', '分支目前工作階段') : 'Fork conversation', detail: '/fork', keywords: 'fork branch session copy duplicate 分支', idle: true, run: () => updateSession({ action: 'fork' }) },
      ...(snapshot?.context?.revision ? [{ icon: '↘', label: stageCopy('Compact conversation locally', '本地压缩会话', '本機壓縮對話'), detail: stageCopy('No model call', '无需调用模型', '無需呼叫模型'), keywords: 'compact history context 压缩 上下文 壓縮', idle: true, run: () => maintainRuntime(snapshot) }] : []),
      { icon: '↓', label: language !== 'en' ? chinese('导出 Markdown 对话记录', '匯出 Markdown 對話記錄') : 'Export Markdown transcript', detail: '/export', keywords: 'export markdown save transcript 导出 匯出', run: exportConversationMarkdown },
      { icon: '▣', label: language !== 'en' ? chinese('添加或创建项目', '加入或建立專案') : 'Add or create project', detail: language !== 'en' ? chinese('选择项目文件夹', '選擇專案資料夾') : 'Choose a project folder', keywords: 'add new open create project workspace folder', idle: true, run: openProjectDialog },
      { icon: '›', label: copy.focusComposer, detail: language !== 'en' ? chinese('发送消息', '傳送訊息') : 'Message CoBun', keywords: 'focus prompt message composer', run: focusMessageComposer },
      { icon: '◫', label: copy.openActivity, detail: language !== 'en' ? chinese('运行状态与工具', '執行狀態與工具') : 'Runtime and tools', keywords: 'activity details runtime tools', run: () => setInspector(true, 'activity') },
      { icon: '⚙', label: copy.openSettings, detail: menuShortcut(','), keywords: 'settings preferences configuration', run: () => setInspector(true, 'settings') },
      ...(document.getElementById('desktopUpdateSettings')
        ? [{
          icon: '↻',
          label: stageCopy('Check for updates…', '检查桌面端更新…', '檢查桌面版更新…'),
          detail: stageCopy('Software updates', '软件更新', '軟體更新'),
          keywords: 'update desktop check version software 更新 检查更新 檢查更新 软件更新 軟體更新',
          run: () => window.dispatchEvent(new Event('cobun:show-update-settings')),
        }]
        : []),
      { icon: '◧', label: language !== 'en' ? chinese('切换导航栏', '切換導覽列') : 'Toggle navigation', detail: menuShortcut('B'), keywords: 'toggle sidebar navigation focus', run: toggleNavigation },
      { icon: '＋', label: language !== 'en' ? chinese('添加文件上下文', '加入檔案上下文') : 'Add file context', detail: language !== 'en' ? chinese('搜索工作区文件', '搜尋工作區檔案') : 'Search workspace files', keywords: 'add context file', idle: true, run: openContextPicker },
    ];
    for (const preset of elements.reviewPresets.querySelectorAll('[data-review-preset]')) {
      actions.push({ icon: '◇', label: (language === 'en' ? 'Review' : chinese('审查', '審查')) + ' · ' + preset.textContent,
        detail: '/review ' + preset.dataset.reviewPreset, keywords: 'review project', idle: true,
        run: () => setComposerValue('/review ' + preset.dataset.reviewPreset) });
    }
    for (const definition of slashCommands) {
      actions.push({
        icon: '/',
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
          icon: '$',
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
        icon: '»',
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
        navigation: 'project', icon: '▱', label: button.querySelector('strong').textContent, detail: button.dataset.projectPath,
        keywords: 'project workspace folder 项目 專案 ' + button.dataset.projectPath,
        idle: true, run: () => launchProject(button.dataset.projectPath, button),
      });
    }
    appendChatActions(actions, status);
    for (const model of status.modelOptions || []) {
      if (model.id === status.activeModel) continue;
      actions.push({
        icon: '◇',
        label: model.label || model.id,
        detail: copy.switchModel,
        keywords: 'model ' + model.id,
        idle: true,
        run: () => applySettings({ model: model.id }, false),
      });
    }
    for (const mode of ['strict', 'normal', 'auto', 'plan']) {
      if (status.permissions && status.permissions.mode === mode) continue;
      actions.push({
        icon: '◆',
        label: formatPermissionMode(mode),
        detail: copy.switchMode,
        keywords: 'permission mode security ' + mode,
        idle: true,
        run: () => requestPermissionMode(mode, false),
      });
    }
    return actions;
  }

  function renderCommandPalette() {
    const query = elements.commandSearch.value.trim().toLocaleLowerCase();
    paletteActions = buildPaletteActions().filter((action) => (!navigationPalette || action.navigation) && paletteMatches(action, query));
    paletteSelection = Math.max(0, Math.min(paletteSelection, paletteActions.length - 1));
    elements.commandResults.replaceChildren();
    let container = elements.commandResults, groupKind;
    paletteActions.forEach((action, index) => {
      if (navigationPalette && groupKind !== action.navigation) {
        groupKind = action.navigation;
        container = document.createElement('div');
        container.className = 'navigation-results-group';
        container.setAttribute('role', 'group');
        const heading = document.createElement('div');
        heading.className = 'navigation-results-heading';
        heading.id = 'navigation-' + groupKind;
        heading.textContent = groupKind === 'project' ? stageCopy('Projects', '项目', '專案')
          : document.body.dataset.mode === 'chat' ? stageCopy('Recent chats', '最近对话', '最近對話')
          : stageCopy('Chats', '聊天', '對話') + ' · ' + workspaceName(state.status?.workspace);
        container.setAttribute('aria-labelledby', heading.id);
        container.append(heading);
        elements.commandResults.append(container);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'command-result-' + index;
      button.className = 'command-result';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', index === paletteSelection ? 'true' : 'false');
      button.disabled = Boolean(action.idle && state.busy);
      const icon = document.createElement('span');
      icon.className = 'command-result-icon';
      if (action.navigation) {
        icon.innerHTML = action.navigation === 'project' ? '${renderUiIcon("folder")}' : '${
          renderUiIcon("chat")
        }';
        if (action.current) button.setAttribute('aria-current', 'page');
      } else icon.textContent = action.icon;
      const body = document.createElement('span');
      body.className = 'command-result-copy';
      const label = document.createElement('strong');
      label.textContent = action.label;
      const detail = document.createElement('small');
      detail.textContent = action.detail || copy.action;
      body.append(label, detail);
      button.append(icon, body);
      button.addEventListener('mouseenter', () => {
        paletteSelection = index;
        syncPaletteSelection();
      });
      button.addEventListener('click', () => executePaletteAction(index));
      container.append(button);
    });
    elements.commandEmpty.hidden = paletteActions.length !== 0;
    syncPaletteSelection();
  }

  function syncPaletteSelection() {
    let activeId = '';
    elements.commandResults.querySelectorAll('.command-result').forEach((button, index) => {
      button.setAttribute('aria-selected', index === paletteSelection ? 'true' : 'false');
      if (index === paletteSelection) {
        activeId = button.id;
        button.scrollIntoView({ block: 'nearest' });
      }
    });
    if (activeId) elements.commandSearch.setAttribute('aria-activedescendant', activeId);
    else elements.commandSearch.removeAttribute('aria-activedescendant');
  }

  function openCommandPalette(mode, trigger) {
    if (!elements.commandPalette.hidden) return;
    const chat = document.body.dataset.mode === 'chat';
    navigationPalette = chat || mode === 'navigation';
    const label = navigationPalette ? byId('findConversation').getAttribute('aria-label') : commandSearchLabel;
    elements.commandPalette.classList.toggle('is-navigation', navigationPalette);
    elements.commandEmpty.textContent = chat ? copy.noMatchingChats : navigationPalette ? stageCopy('No matching projects or chats', '没有匹配的项目或聊天', '沒有相符的專案或對話') : elements.commandEmpty.dataset.default;
    paletteFooter.textContent = chat
      ? stageCopy('↑↓ Select · Enter to open · Esc to close', '↑↓ 选择 · Enter 打开 · Esc 关闭', '↑↓ 選擇 · Enter 開啟 · Esc 關閉')
      : commandHint;
    elements.commandSearch.placeholder = label;
    elements.commandSearch.setAttribute('aria-label', label);
    byId('commandPaletteTitle').textContent = navigationPalette ? label : commandDialogLabel;
    paletteReturnFocus = trigger || document.activeElement;
    elements.commandPalette.hidden = false;
    elements.commandPalette.setAttribute('aria-hidden', 'false');
    syncApplicationModalState();
    elements.commandSearch.value = '';
    paletteSelection = 0;
    renderCommandPalette();
    if (!navigationPalette && !state.skills && typeof loadSkills === 'function') {
      void loadSkills(false).then(() => {
        if (!elements.commandPalette.hidden && !navigationPalette) renderCommandPalette();
      }).catch(() => {});
    }
    requestAnimationFrame(() => elements.commandSearch.focus());
  }

  function closeCommandPalette() {
    if (elements.commandPalette.hidden) return;
    elements.commandPalette.hidden = true;
    elements.commandPalette.setAttribute('aria-hidden', 'true');
    syncApplicationModalState();
    const returnTarget = paletteReturnFocus;
    paletteReturnFocus = null;
    if (returnTarget && returnTarget.isConnected) returnTarget.focus();
  }

  function trapCommandPaletteFocus(event) {
    if (event.key !== 'Tab' || elements.commandPalette.hidden) return;
    const focusable = Array.from(elements.commandPalette.querySelectorAll(
      'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
    )).filter((node) => !node.hidden && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden');
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function executePaletteAction(index) {
    const action = paletteActions[index];
    if (!action || (action.idle && state.busy)) return;
    closeCommandPalette();
    Promise.resolve(action.run()).catch((error) => showToast(error.message || String(error), 'error'));
  }

  function movePaletteSelection(delta) {
    if (!paletteActions.length) return;
    paletteSelection = (paletteSelection + delta + paletteActions.length) % paletteActions.length;
    syncPaletteSelection();
  }
`;
