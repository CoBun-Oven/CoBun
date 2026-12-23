import { createContextPickerLayout } from "./WebUiClientContextLayout.js";

/** Split a workspace path into its visible filename and parent label. */
export function contextFileParts(path: unknown, workspace: string) {
  const normalized = String(path || "").replace(/\\/g, "/");
  const separator = normalized.lastIndexOf("/");
  return {
    name: separator >= 0 ? normalized.slice(separator + 1) : normalized,
    directory: separator >= 0 ? normalized.slice(0, separator) : workspace,
  };
}

/** Format a compact uppercase file-type badge for context picker rows. */
export function contextFileBadge(name: unknown) {
  const filename = String(name || "").trim();
  const dot = filename.lastIndexOf(".");
  const ext = dot > 0 && dot < filename.length - 1 ? filename.slice(dot + 1) : "";
  const clean = ext.replace(/[^a-z0-9]/gi, "").toUpperCase();
  if (clean.length >= 1) return clean.slice(0, 4);
  return "FILE";
}

/** Return localized empty-state copy for the context picker result list. */
export function contextPickerEmptyText(loading: boolean, language: string): string {
  if (loading) {
    return language === "zh-TW"
      ? "正在搜尋工作區…"
      : language !== "en"
      ? "正在搜索工作区…"
      : "Searching workspace…";
  }
  return language === "zh-TW"
    ? "沒有相符的工作區檔案"
    : language !== "en"
    ? "没有匹配的工作区文件"
    : "No matching workspace files";
}

/** Compute the next selectable index when moving across non-added context rows. */
export function nextSelectableContextIndex(
  files: string[],
  current: number,
  delta: number,
  isActive: (path: string) => boolean,
): number {
  if (!files.length) return current;
  let next = current;
  for (let attempts = 0; attempts < files.length; attempts += 1) {
    next = (next + delta + files.length) % files.length;
    if (!isActive(files[next]!)) return next;
  }
  return current;
}

/** Return the first or last non-added context row index, or -1 if none are selectable. */
export function boundarySelectableContextIndex(
  files: string[],
  fromEnd: boolean,
  isActive: (path: string) => boolean,
): number {
  const indices = files.map((_, index) => index);
  if (fromEnd) indices.reverse();
  return indices.find(index => !isActive(files[index]!)) ?? -1;
}

/** Workspace file picker used by the Web UI context controls. */
export const WEB_UI_CLIENT_CONTEXT_SCRIPT = String.raw`  let contextPickerFiles = [];
  const positionContextPicker = (${createContextPickerLayout.toString()})(elements);
  let contextPickerSelection = 0;
  let contextPickerRequest = 0;
  let contextPickerTimer = 0;
  let contextPickerReturnFocus = null;
  let contextPickerLastPointer = '';

  const splitContextFilePath = ${contextFileParts.toString()};
  const contextFileBadge = ${contextFileBadge.toString()};
  const contextPickerEmptyText = ${contextPickerEmptyText.toString()};
  const nextSelectableContextIndex = ${nextSelectableContextIndex.toString()};
  const boundarySelectableContextIndex = ${boundarySelectableContextIndex.toString()};
  const contextFileParts = (path) => splitContextFilePath(path, copy.workspace);
  elements.contextResults.addEventListener('scroll', () => syncScrollAffordance(elements.contextResults), { passive: true });

  function activeContextPathSet() {
    const files = state.status && state.status.context && state.status.context.files;
    return new Set((Array.isArray(files) ? files : []).map((file) => String(file.path || '')));
  }

  function isActiveContextFile(path) {
    return activeContextPathSet().has(path);
  }

  function renderContextShelf(contextData) {
    const files = Array.isArray(contextData && contextData.files) ? contextData.files : [];
    const total = Number(contextData && contextData.relevantFiles || files.length);
    elements.contextFileList.replaceChildren();
    elements.contextShelf.hidden = total === 0;
    elements.contextShelf.setAttribute('aria-label', copy.activeContext + ' · ' + total);
    elements.clearContextButton.hidden = total === 0;
    elements.clearContextButton.disabled = state.busy || total === 0;

    for (const file of files) {
      const path = String(file.path || '');
      if (!path) continue;
      const parts = contextFileParts(path);
      const chip = document.createElement('div');
      chip.className = 'context-file-chip' + (file.readOnly ? ' is-read-only' : '');
      chip.setAttribute("aria-description", path);
      const icon = document.createElement('span');
      icon.className = 'context-file-chip-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = contextFileBadge(parts.name);
      const body = document.createElement('span');
      body.className = 'context-file-copy';
      const name = document.createElement('strong');
      name.textContent = parts.name;
      const directory = document.createElement('small');
      directory.textContent = parts.directory;
      body.append(name, directory);
      chip.append(icon, body);
      if (file.readOnly) {
        const readOnly = document.createElement('small');
        readOnly.className = 'context-file-readonly';
        readOnly.textContent = copy.readOnlyContext;
        chip.append(readOnly);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'context-file-remove';
      remove.disabled = state.busy;
      remove.setAttribute('aria-label', copy.removeContext + ': ' + path);
      remove.textContent = '×';
      remove.addEventListener('click', () => removeContextFile(path));
      chip.append(remove);
      elements.contextFileList.append(chip);
    }

    if (total > files.length) {
      const overflow = document.createElement('span');
      overflow.className = 'context-file-overflow';
      overflow.textContent = '+' + (total - files.length) + ' ' + copy.contextMore;
      elements.contextFileList.append(overflow);
    }
  }

  function renderContextPicker(loading = false) {
    elements.contextResults.replaceChildren();
    const activePaths = activeContextPathSet();
    for (const [index, path] of contextPickerFiles.entries()) {
      const parts = contextFileParts(path);
      const added = activePaths.has(path);
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'context-result-' + index;
      button.className = 'context-result' + (added ? ' is-added' : '');
      button.dataset.contextPath = path;
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', !added && index === contextPickerSelection ? 'true' : 'false');
      button.setAttribute('aria-disabled', added ? 'true' : 'false');
      button.disabled = added;
      const icon = document.createElement('span');
      icon.className = 'context-result-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = contextFileBadge(parts.name);
      const body = document.createElement('span');
      body.className = 'context-result-copy';
      const name = document.createElement('strong');
      name.textContent = parts.name;
      const directory = document.createElement('small');
      directory.textContent = parts.directory;
      body.append(name, directory);
      const action = document.createElement('span');
      action.className = 'context-result-action';
      action.textContent = added ? copy.contextAdded : language !== 'en' ? chinese('添加', '加入') : 'Add';
      button.append(icon, body, action);
      button.addEventListener('pointermove', (event) => {
        if (added) return;
        const point = event.clientX + ',' + event.clientY;
        if (point === contextPickerLastPointer) return;
        contextPickerLastPointer = point;
        if (contextPickerSelection === index) return;
        contextPickerSelection = index;
        syncContextPickerSelection(false);
      });
      button.addEventListener('click', () => addContextFile(index));
      elements.contextResults.append(button);
    }
    elements.contextEmpty.hidden = contextPickerFiles.length !== 0;
    if (!contextPickerFiles.length) {
      elements.contextEmpty.textContent = contextPickerEmptyText(loading, language);
    }
    syncContextPickerSelection(false);
    syncScrollAffordance(elements.contextResults);
  }

  function syncContextPickerSelection(reveal = true) {
    let activeId = '';
    elements.contextResults.querySelectorAll('.context-result').forEach((button, index) => {
      const selected = !button.disabled && index === contextPickerSelection;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) {
        activeId = button.id;
        if (reveal) button.scrollIntoView({ block: 'nearest' });
      }
    });
    if (activeId) elements.contextSearch.setAttribute('aria-activedescendant', activeId);
    else elements.contextSearch.removeAttribute('aria-activedescendant');
  }

  async function refreshContextPicker() {
    const requestId = ++contextPickerRequest;
    elements.contextPicker.classList.add('is-loading');
    if (!contextPickerFiles.length) {
      elements.contextEmpty.hidden = false;
      elements.contextEmpty.textContent = contextPickerEmptyText(true, language);
    }
    try {
      const query = elements.contextSearch.value.trim();
      const result = await api('completions', { query: { query } });
      if (requestId !== contextPickerRequest || elements.contextPicker.hidden) return;
      contextPickerFiles = Array.isArray(result.files) ? result.files : [];
      contextPickerSelection = contextPickerFiles.findIndex((path) => !isActiveContextFile(path));
      renderContextPicker(false);
    } catch (error) {
      if (requestId !== contextPickerRequest || elements.contextPicker.hidden) return;
      contextPickerFiles = [];
      elements.contextResults.replaceChildren();
      elements.contextEmpty.hidden = false;
      elements.contextEmpty.textContent = error.message || String(error);
    } finally {
      if (requestId === contextPickerRequest) elements.contextPicker.classList.remove('is-loading');
    }
  }

  function queueContextPickerRefresh() {
    if (contextPickerTimer) window.clearTimeout(contextPickerTimer);
    contextPickerTimer = window.setTimeout(() => {
      contextPickerTimer = 0;
      void refreshContextPicker();
    }, 90);
  }

  function openContextPicker() {
    if (state.busy || !state.ready) {
      if (!state.ready) showToast(copy.waitForConnection, 'warning');
      return;
    }
    if (!elements.contextPicker.hidden) {
      elements.contextSearch.focus();
      return;
    }
    if (elements.inspector.classList.contains('is-open')) setInspector(false);
    showConversation();
    document.dispatchEvent(new Event('cobun:surface-change'));
    contextPickerReturnFocus = document.activeElement;
    elements.contextPicker.hidden = false;
    elements.contextPicker.setAttribute('aria-hidden', 'false');
    elements.contextPickerButton.setAttribute('aria-expanded', 'true');
    elements.contextSearch.value = '';
    contextPickerFiles = [];
    contextPickerSelection = 0;
    contextPickerLastPointer = '';
    renderContextPicker(true);
    closeSidebar();
    positionContextPicker();
    requestAnimationFrame(() => elements.contextSearch.focus());
    void refreshContextPicker();
  }

  function closeContextPicker(options) {
    if (elements.contextPicker.hidden) return;
    contextPickerRequest += 1;
    if (contextPickerTimer) window.clearTimeout(contextPickerTimer);
    contextPickerTimer = 0;
    elements.contextPicker.hidden = true;
    elements.contextPicker.setAttribute('aria-hidden', 'true');
    elements.contextPickerButton.setAttribute('aria-expanded', 'false');
    elements.contextSearch.removeAttribute('aria-activedescendant');
    const returnTarget = contextPickerReturnFocus;
    contextPickerReturnFocus = null;
    if (!(options && options.skipRestore) && returnTarget && returnTarget.isConnected) returnTarget.focus();
  }

  function moveContextPickerSelection(delta) {
    const next = nextSelectableContextIndex(contextPickerFiles, contextPickerSelection, delta, isActiveContextFile);
    if (next === contextPickerSelection) return;
    contextPickerSelection = next;
    syncContextPickerSelection();
  }

  function setContextPickerBoundary(fromEnd) {
    contextPickerSelection = boundarySelectableContextIndex(contextPickerFiles, fromEnd, isActiveContextFile);
    syncContextPickerSelection();
  }

  function addContextFile(index) {
    const path = contextPickerFiles[index];
    if (!path || state.busy || isActiveContextFile(path)) return;
    const draft = elements.prompt.value;
    closeContextPicker({ skipRestore: true });
    void submitTurn('/add ' + path, { restoreDraft: draft });
  }

  function removeContextFile(path) {
    if (!path || state.busy || !state.ready) {
      if (!state.ready) showToast(copy.waitForConnection, 'warning');
      return;
    }
    const draft = elements.prompt.value;
    void submitTurn('/drop ' + path, { restoreDraft: draft });
  }

  function clearContextFiles() {
    if (state.busy || !state.ready) {
      if (!state.ready) showToast(copy.waitForConnection, 'warning');
      return;
    }
    const draft = elements.prompt.value;
    void submitTurn('/drop all', { restoreDraft: draft });
  }
`;
