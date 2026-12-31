import type { createSessionSync } from "./WebUiClientConnection.js";
import type { bindHoverCards } from "./WebUiHoverCards.js";

export interface TaskWorkspaceProject {
  id?: string;
  name?: string;
  path?: string;
  available?: boolean;
  archivedAt?: string;
}

export interface TaskWorkspaceStatus {
  workspace?: string;
  defaultTaskPath?: string;
  projects?: TaskWorkspaceProject[];
}

export interface TaskWorkspacePickerDeps {
  createHover: ReturnType<typeof bindHoverCards>;
  isReady: () => boolean;
  getStatus: () => TaskWorkspaceStatus | null;
  getChatPath: () => string;
  projectPathKey: (path: string) => string;
  launchProject: (path: string, trigger: HTMLElement, create?: boolean) => Promise<void> | void;
  pickProjectFolder: (trigger: HTMLElement, newTask: boolean) => void;
  createTask: (path: string, trigger: HTMLElement) => void;
  showWorkspaceMode: (mode: string, landing: boolean, moveFocus?: boolean) => void;
  folderIconSvg: string;
  noProjectLabel: string;
  emptySearchLabel: string;
}

export interface TaskWorkspacePickerHandle {
  sync: () => void;
  open: (anchor?: HTMLElement) => void;
  close: (restoreFocus?: boolean) => void;
}

/** Bind the Codex-style workspace/project selector bar above the Task empty composer. */
export function bindTaskWorkspacePicker(deps: TaskWorkspacePickerDeps): TaskWorkspacePickerHandle {
  const bar = document.getElementById("taskWorkspaceBar");
  const trigger = document.getElementById("taskWorkspaceTrigger") as HTMLButtonElement | null;
  const label = document.getElementById("taskWorkspaceLabel");
  const menu = document.getElementById("taskWorkspaceMenu");
  const search = document.getElementById("taskWorkspaceSearch") as HTMLInputElement | null;
  const list = document.getElementById("taskWorkspaceList");
  const openFolder = document.getElementById("taskWorkspaceOpenFolder") as HTMLButtonElement | null;
  const noneButton = document.getElementById("taskWorkspaceNone") as HTMLButtonElement | null;
  if (!bar || !trigger || !label || !menu || !search || !list || !openFolder || !noneButton) {
    return { sync: () => {}, open: () => {}, close: () => {} };
  }

  const baseName = (value: string): string => {
    const parts = value.replace(/\\/g, "/").split("/").filter(Boolean);
    return parts[parts.length - 1] || value;
  };

  let newTaskAnchor: HTMLElement | undefined;
  let preview = false;
  let drag: { pointer: number; y: number; top: number; moved: boolean } | undefined;
  let displayedProjects = "";
  const stopScroll = () => {
    if (drag && list.hasPointerCapture(drag.pointer)) list.releasePointerCapture(drag.pointer);
    drag = undefined;
    list.classList.remove("is-scrolling");
  };
  const position = () => {
    if (!newTaskAnchor) return;
    const rect = newTaskAnchor.getBoundingClientRect();
    menu.style.left = Math.max(10, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 10))
      + "px";
    menu.style.top =
      Math.max(8, Math.min(rect.bottom + 7, window.innerHeight - menu.offsetHeight - 8)) + "px";
  };
  const hoverCard = deps.createHover(() => {
    if (newTaskAnchor && !drag) close();
  });
  const keepOpen = () => {
    if (newTaskAnchor) hoverCard.enter();
  };
  const dismissOutside = (event: PointerEvent) => {
    if (newTaskAnchor && event.pointerType === "mouse" && !drag) hoverCard.leave();
  };
  menu.addEventListener("pointerenter", keepOpen);
  menu.addEventListener("pointerleave", dismissOutside);
  const close = (restoreFocus = false) => {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.setAttribute("aria-hidden", "true");
    const anchor = newTaskAnchor || trigger;
    anchor.setAttribute("aria-expanded", "false");
    if (newTaskAnchor) {
      hoverCard.clear();
      preview = false;
      newTaskAnchor.removeEventListener("pointerenter", keepOpen);
      newTaskAnchor.removeEventListener("pointerleave", dismissOutside);
      stopScroll();
      newTaskAnchor = undefined;
      menu.removeAttribute("tabindex");
      menu.classList.remove("is-new-task");
      menu.style.removeProperty("left");
      menu.style.removeProperty("top");
      bar.append(menu);
    }
    if (restoreFocus) anchor.focus();
  };

  const sync = () => {
    const status = deps.getStatus();
    const home = deps.getChatPath();
    const workspace = status?.workspace || "";
    const homeKey = home ? deps.projectPathKey(home) : "";
    const workspaceKey = workspace ? deps.projectPathKey(workspace) : "";
    const taskKey = deps.projectPathKey(status?.defaultTaskPath || "");
    const isNoProject = !workspace || workspaceKey === homeKey || workspaceKey === taskKey;

    label.textContent = isNoProject ? deps.noProjectLabel : baseName(workspace);
    trigger.setAttribute("aria-description", isNoProject ? deps.noProjectLabel : workspace);
    noneButton.classList.toggle("is-active", isNoProject);
    noneButton.setAttribute("aria-pressed", String(isNoProject));

    const query = search.value.trim().toLowerCase();
    const choices = [...(status?.projects || [])];
    if (newTaskAnchor && !isNoProject) {
      const current = choices.findIndex(p => deps.projectPathKey(p.path || "") === workspaceKey);
      if (current < 0) choices.unshift({ path: workspace, available: true });
      else if (current > 0) choices.unshift(...choices.splice(current, 1));
    }
    const projects = choices.filter((project) => {
      if (project.available !== true || project.archivedAt || !project.path) return false;
      const key = deps.projectPathKey(project.path);
      if (key === homeKey || key === taskKey) return false;
      if (!query) return true;
      const name = (project.name || baseName(project.path)).toLowerCase();
      return name.includes(query) || project.path.toLowerCase().includes(query);
    });

    const signature = JSON.stringify([
      Boolean(newTaskAnchor),
      workspaceKey,
      projects.map(p => [p.path, p.name]),
    ]);
    if (displayedProjects === signature) return;
    displayedProjects = signature;
    list.replaceChildren();
    if (!projects.length) {
      if (newTaskAnchor) return;
      const empty = document.createElement("p");
      empty.className = "task-workspace-empty";
      empty.textContent = deps.emptySearchLabel;
      list.append(empty);
      return;
    }

    for (const project of projects) {
      const projectPath = project.path || "";
      const active = Boolean(workspaceKey) && deps.projectPathKey(projectPath) === workspaceKey;
      const row = document.createElement("button");
      row.type = "button";
      row.className = "task-workspace-item";
      row.classList.toggle("is-active", active);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(active));
      row.dataset.workspaceProjectPath = projectPath;
      const icon = document.createElement("span");
      icon.className = "task-workspace-item-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = deps.folderIconSvg;

      const itemCopy = document.createElement("span");
      itemCopy.className = "task-workspace-item-copy";
      const title = document.createElement("strong");
      title.textContent = project.name || baseName(projectPath);
      itemCopy.append(title);
      if (!newTaskAnchor) {
        const sub = document.createElement("small");
        sub.textContent = projectPath;
        itemCopy.append(sub);
      } else {
        row.setAttribute("aria-description", projectPath);
      }

      row.append(icon, itemCopy);
      list.append(row);
    }
  };

  const open = (anchor?: HTMLElement, hover = false) => {
    if (!menu.hidden) {
      if (hover) return;
      const same = anchor === newTaskAnchor;
      if (same && preview) {
        preview = false;
        keepOpen();
        menu.focus({ preventScroll: true });
        return;
      }
      close(true);
      if (same) return;
    }
    preview = hover;
    newTaskAnchor = anchor;
    if (anchor) {
      hoverCard.enter();
      anchor.addEventListener("pointerenter", keepOpen);
      anchor.addEventListener("pointerleave", dismissOutside);
      anchor.setAttribute("aria-haspopup", "dialog");
      anchor.setAttribute("aria-controls", menu.id);
      document.body.append(menu);
      menu.classList.add("is-new-task");
      menu.setAttribute("tabindex", "-1");
    }
    search.value = "";
    sync();
    menu.hidden = false;
    menu.setAttribute("aria-hidden", "false");
    (anchor || trigger).setAttribute("aria-expanded", "true");
    position();
    if (anchor) {
      list.scrollTop = 0;
      if (!hover) menu.focus({ preventScroll: true });
    } else search.focus();
  };

  const newTask = document.getElementById("newTaskButton");
  newTask?.addEventListener("pointerenter", event => {
    if (
      event.pointerType === "mouse" && !event.buttons && document.body.dataset.mode === "task"
      && deps.isReady() && deps.getStatus()?.defaultTaskPath
    ) open(newTask, true);
  });
  document.addEventListener("keydown", event => {
    if (!preview || event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    close();
  });

  trigger.addEventListener("click", () => {
    if (menu.hidden) open();
    else close(true);
  });

  search.addEventListener("input", sync);

  list.addEventListener("click", (event) => {
    const target = event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>("[data-workspace-project-path]")
      : null;
    if (!target || !deps.isReady()) return;
    const projectPath = target.dataset.workspaceProjectPath || "";
    if (!projectPath) return;
    const workspace = deps.getStatus()?.workspace || "";
    const anchor = newTaskAnchor;
    close();
    if (anchor) return deps.createTask(projectPath, anchor);
    if (deps.projectPathKey(projectPath) !== deps.projectPathKey(workspace)) {
      void deps.launchProject(projectPath, trigger);
    }
  });

  openFolder.addEventListener("click", () => {
    if (!deps.isReady()) return;
    const anchor = newTaskAnchor;
    close();
    deps.pickProjectFolder(anchor || trigger, !!anchor);
  });

  noneButton.addEventListener("click", () => {
    if (!deps.isReady()) return;
    const status = deps.getStatus();
    const target = status?.defaultTaskPath;
    const anchor = newTaskAnchor;
    close();
    if (anchor) return deps.createTask(target || "", anchor);
    if (target && deps.projectPathKey(status?.workspace || "") !== deps.projectPathKey(target)) {
      void deps.launchProject(target, trigger, true);
    } else {
      deps.showWorkspaceMode("task", false);
    }
  });

  // A short click selects. A vertical drag pans only the project list.
  list.addEventListener("pointerdown", (event) => {
    if (
      !newTaskAnchor || event.button !== 0 || !event.isPrimary || event.pointerType === "touch"
      || list.scrollHeight <= list.clientHeight
    ) return;
    drag = { pointer: event.pointerId, y: event.clientY, top: list.scrollTop, moved: false };
  });
  list.addEventListener("pointermove", (event) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    if (!event.buttons) return stopScroll();
    const distance = drag.y - event.clientY;
    if (!drag.moved) {
      if (Math.abs(distance) < 5) return;
      list.setPointerCapture(event.pointerId);
      list.classList.add("is-scrolling");
      drag.moved = true;
    }
    list.scrollTop = drag.top + distance;
  });
  window.addEventListener("pointerup", () => {
    if (drag) stopScroll();
  });
  list.addEventListener("pointercancel", stopScroll);
  menu.addEventListener("keydown", (event) => {
    keepOpen();
    if (newTaskAnchor && ["ArrowDown", "ArrowUp", "Home", "End", "Tab"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const items = [...list.querySelectorAll("button"), openFolder, noneButton];
      const index = items.findIndex(item => item === document.activeElement);
      const backwards = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey);
      const next = event.key === "Home" ? 0 : event.key === "End"
        ? items.length - 1
        : index < 0
        ? (backwards ? items.length - 1 : 0)
        : (index + (backwards ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (
      !menu.hidden && event.target instanceof Node && !menu.contains(event.target)
      && !(newTaskAnchor || bar).contains(event.target)
    ) {
      close();
    }
  });

  window.addEventListener("resize", position);
  window.addEventListener("cobun:projects-updated", sync);
  window.addEventListener("cobun:workspace-mode-changed", () => {
    close();
    sync();
  });
  sync();
  return { sync, open, close };
}

type WorkspaceMode = "chat" | "task";

/** The visible controls must follow the same readiness rules as their actions. */
export function createWorkspaceNavigation(
  state: {
    ready: boolean;
    busy: boolean;
    sessionChanging: boolean;
    projectLaunchPending: boolean;
    activeTurnId?: string | null;
    submitting: boolean;
    stopping: boolean;
    externalTurn: boolean;
    observingRemoteTurn: boolean;
    status?: { composerDraft?: boolean; canBackground?: boolean; projectArchivedAt?: string };
  },
  elements: {
    sidebar: HTMLElement;
    newProjectButton: HTMLButtonElement;
    newTaskButton: HTMLButtonElement;
  },
  button: (id: string) => HTMLButtonElement,
  uploadingImages: () => boolean,
  setArchiveBusy: (busy: boolean) => void,
) {
  function canNavigateWorkspace() {
    // A new desktop draft must finish saving its file before the worker can be replaced.
    return state.ready && !state.sessionChanging && !state.projectLaunchPending
      && !(state.status?.composerDraft && uploadingImages())
      && (!state.busy || (!!state.status?.canBackground && !!state.activeTurnId
        && !state.submitting && !state.stopping && !state.externalTurn
        && !state.observingRemoteTurn));
  }
  const chat = button("chatMode");
  const task = button("taskMode");
  const promote = button("promoteTaskButton");
  let lastMode: string | undefined;
  function syncNavigationControls(refreshRows = false) {
    const disabled = !canNavigateWorkspace();
    const mode = disabled ? "locked" : state.busy ? "navigating" : "idle";
    elements.newProjectButton.disabled = disabled;
    promote.disabled = state.busy || elements.newProjectButton.disabled;
    chat.disabled = task.disabled = elements.newProjectButton.disabled;
    if (lastMode === mode && !refreshRows) return;
    lastMode = mode;
    elements.newTaskButton.disabled = disabled || !!state.status?.projectArchivedAt;
    setArchiveBusy(disabled || state.busy);
    const rows = elements.sidebar.querySelectorAll<HTMLButtonElement>(
      ".session-row button, .pinned-chat-row button, .pinned-chat-preview, "
        + ".registered-project > button:not(.project-disclosure, #projectToggle)",
    );
    for (const row of rows) {
      row.disabled = disabled || (state.busy
        && !row.matches(".recent-session, [data-project-path], #addCurrentChat"));
    }
  }
  return { canNavigateWorkspace, syncNavigationControls };
}

/** Keep sidebar shortcuts, settings and the workspace in sync across Chat and Task. */
export function bindWorkspaceModes(deps: {
  canNavigateWorkspace: () => boolean;
  byId: (id: string) => HTMLElement;
  state: {
    ready: boolean;
    busy: boolean;
    sessionChanging: boolean;
    projectLaunchPending: boolean;
    status?: {
      workspace: string;
      defaultTaskPath?: string;
      canSwitchWorkspaceMode?: boolean;
      backgroundSessions?: string[];
      backgroundTaskPath?: string;
    };
  };
  elements: {
    searchToggle: HTMLElement;
    searchEnabled: HTMLElement;
    projectList: HTMLElement;
    prompt: HTMLTextAreaElement;
  };
  stageCopy: (en: string, zh: string, tw: string) => string;
  navigateSettingsSection: (id: string, focus: boolean) => void;
  closeSlashCommands: () => void;
  syncTaskWorkspace: () => void;
  setWorkbench: (tab: null, focus: boolean) => void;
  mobileSidebarQuery: Pick<MediaQueryList, "matches">;
  closeSidebar: () => void;
  drafts: { save: (value: string) => void };
  sessionSync: ReturnType<typeof createSessionSync>;
  loadSlashCommands: () => Promise<unknown>;
  changeMode: (mode: WorkspaceMode) => Promise<{ ok: boolean; message?: string }>;
  copy: { projectSwitchFailed: string };
  showToast: (message: string, tone: "error") => void;
  projectErrorMessage: (error: unknown) => string;
  launchProject: (
    path: string,
    trigger: HTMLElement,
    create: boolean,
    silent?: boolean,
  ) => Promise<unknown>;
}) {
  const {
    byId,
    state,
    elements,
    stageCopy,
    navigateSettingsSection,
    closeSlashCommands,
    syncTaskWorkspace,
    setWorkbench,
    mobileSidebarQuery,
    closeSidebar,
    drafts,
    sessionSync,
    loadSlashCommands,
    changeMode,
    copy,
    showToast,
    projectErrorMessage,
    launchProject,
  } = deps;
  const chatMode = byId("chatMode");
  const taskMode = byId("taskMode");
  const findConversation = byId("findConversation");
  const projectSearchLabel = findConversation.getAttribute("aria-label") || "";
  const taskSearchLabel = elements.searchToggle.getAttribute("aria-label") || "";
  const modeTitledTabs = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".settings-index button[data-settings-target]"),
  ).flatMap(tab => {
    const label = tab.querySelector<HTMLElement>("span[data-chat-title]");
    return label ? [{ tab, label, taskTitle: label.textContent || "" }] : [];
  });
  function syncModeControls() {
    const chat = document.body.dataset.mode === "chat";
    const webLabel = chat ? stageCopy("Search the web", "联网搜索", "網路搜尋") : taskSearchLabel;
    elements.searchToggle.setAttribute("aria-label", webLabel);
    elements.searchToggle.querySelector("span")!.textContent = webLabel;
    elements.searchEnabled.setAttribute("aria-label", webLabel);
    const searchLabel = chat
      ? findConversation.dataset.chatTitle || projectSearchLabel
      : projectSearchLabel;
    findConversation.setAttribute("aria-label", searchLabel);
    if (chat) findConversation.setAttribute("aria-keyshortcuts", "Control+k Meta+k");
    else findConversation.removeAttribute("aria-keyshortcuts");
    for (const { tab, label, taskTitle } of modeTitledTabs) {
      const nextTitle = chat ? label.dataset.chatTitle || taskTitle : taskTitle;
      label.textContent = nextTitle;
      if (tab.getAttribute("aria-selected") === "true")
        byId("settingsTitle").textContent = nextTitle;
    }
    for (const id of ["settingsSecurityTab", "settingsCapabilitiesTab"]) {
      const tab = byId(id);
      tab.hidden = chat;
      if (chat && tab.getAttribute("aria-selected") === "true")
        navigateSettingsSection("settingsGeneral", false);
    }
    if (chat) closeSlashCommands();
  }
  syncModeControls();
  let modeEnterTimer = 0;
  function finishModeEnter() {
    document.body.classList.remove("is-mode-switching");
    document.body.classList.remove("is-mode-entering");
    void document.body.offsetWidth;
    document.body.classList.add("is-mode-entering");
    if (modeEnterTimer) window.clearTimeout(modeEnterTimer);
    modeEnterTimer = window.setTimeout(() => {
      document.body.classList.remove("is-mode-entering");
      modeEnterTimer = 0;
    }, 180);
  }
  function showWorkspaceMode(mode: WorkspaceMode, landing: boolean, moveFocus = true) {
    document.body.dataset.mode = mode;
    syncModeControls();
    byId("taskLanding").hidden = !landing;
    document.body.classList.toggle("choosing-project", landing);
    syncTaskWorkspace();
    chatMode.setAttribute("aria-pressed", String(mode === "chat"));
    taskMode.setAttribute("aria-pressed", String(mode === "task"));
    const heading = byId("emptyStateHeading");
    if (heading) {
      heading.classList.remove("from-specimen", "swapping", "leaving");
      heading.removeAttribute("aria-label");
      const nextTitle = mode === "chat" ? heading.dataset.chatTitle : heading.dataset.taskTitle;
      if (nextTitle) heading.textContent = nextTitle;
    }
    setWorkbench(null, false);
    window.dispatchEvent(new Event("cobun:workspace-mode-changed"));
    if (!moveFocus) {
      if (landing && elements.prompt === document.activeElement) byId("openTaskFolder").focus();
      return;
    }
    if (mobileSidebarQuery.matches) closeSidebar();
    if (landing) byId("openTaskFolder").focus();
    else elements.prompt.focus();
  }
  async function switchWorkspaceModeInPlace(mode: WorkspaceMode) {
    if (!state.ready || state.busy || state.sessionChanging || state.projectLaunchPending) return;
    const previousMode = document.body.dataset.mode === "chat" ? "chat" : "task";
    if (previousMode === mode) return;
    const previousLanding = document.body.classList.contains("choosing-project");
    drafts.save(elements.prompt.value);
    sessionSync.begin();
    chatMode.setAttribute("aria-pressed", String(mode === "chat"));
    taskMode.setAttribute("aria-pressed", String(mode === "task"));
    document.body.classList.add("is-mode-switching");
    try {
      const result = await changeMode(mode);
      if (!result || !result.ok) {
        throw new Error(result && result.message || copy.projectSwitchFailed);
      }
      showWorkspaceMode(mode, false);
      await sessionSync.refresh(true);
      finishModeEnter();
    } catch (error) {
      document.body.classList.remove("is-mode-switching");
      showWorkspaceMode(previousMode, previousLanding, false);
      showToast(projectErrorMessage(error), "error");
    } finally {
      await sessionSync.finish();
    }
  }
  function selectDesktopMode(mode: WorkspaceMode) {
    if (!deps.canNavigateWorkspace()) return;
    if (document.body.dataset.mode === mode) return;
    if (
      !state.busy && !state.status?.backgroundSessions?.length
      && state.status?.canSwitchWorkspaceMode
    ) {
      void switchWorkspaceModeInPlace(mode);
      return;
    }
    if (!state.status) return;
    const home = decodeURIComponent(document.body.dataset.chatPath || "");
    if (mode === "chat" && state.status.workspace !== home) {
      chatMode.setAttribute("aria-pressed", "true");
      taskMode.setAttribute("aria-pressed", "false");
      document.body.classList.add("is-mode-switching");
      void launchProject(home, chatMode, true, true);
      return;
    }
    if (mode === "task" && state.status.workspace === home) {
      if (state.status.backgroundTaskPath) {
        void launchProject(state.status.backgroundTaskPath, taskMode, false, true);
        return;
      }
      const firstProject = elements.projectList.querySelector<HTMLElement>("[data-project-path]");
      if (firstProject && firstProject.dataset.projectPath) {
        chatMode.setAttribute("aria-pressed", "false");
        taskMode.setAttribute("aria-pressed", "true");
        document.body.classList.add("is-mode-switching");
        void launchProject(firstProject.dataset.projectPath, taskMode, false, true);
        return;
      }
      if (state.status.defaultTaskPath) {
        void launchProject(state.status.defaultTaskPath, taskMode, true);
        return;
      }
    }
    showWorkspaceMode(mode, false);
    if (mode === "task") void loadSlashCommands();
    finishModeEnter();
  }
  return { chatMode, taskMode, selectDesktopMode, showWorkspaceMode };
}

import { renderUiIcon } from "./WebUiIcon.js";

export const WEB_UI_CLIENT_WORKSPACE_PICKER_SCRIPT =
  `const initTaskWorkspacePicker = () => (${bindTaskWorkspacePicker.toString()})({
  createHover,
  isReady: canNavigateWorkspace,
  getStatus: () => state.status,
  getChatPath: () => decodeURIComponent(document.body.dataset.chatPath || ''),
  projectPathKey,
  launchProject,
  createTask: createTaskInWorkspace,
  pickProjectFolder,
  showWorkspaceMode,
  folderIconSvg: ${JSON.stringify(renderUiIcon("folder"))},
  noProjectLabel: stageCopy("Work without a project", "不在项目中工作", "不在專案中工作"),
  emptySearchLabel: stageCopy("No matching projects", "没有匹配的项目", "沒有符合的專案"),
});\n`;
