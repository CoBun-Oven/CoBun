export interface TaskWorkspaceProject {
  id?: string;
  name?: string;
  path?: string;
  available?: boolean;
  archivedAt?: string;
}

export interface TaskWorkspaceStatus {
  workspace?: string;
  projects?: TaskWorkspaceProject[];
}

export interface TaskWorkspacePickerDeps {
  isReady: () => boolean;
  getStatus: () => TaskWorkspaceStatus | null;
  getChatPath: () => string;
  projectPathKey: (path: string) => string;
  launchProject: (path: string, trigger: HTMLElement, create?: boolean) => Promise<void> | void;
  openProjectDialog: (event?: Event) => void;
  showWorkspaceMode: (mode: string, landing: boolean, moveFocus?: boolean) => void;
  folderIconSvg: string;
  noProjectLabel: string;
  emptySearchLabel: string;
}

export interface TaskWorkspacePickerHandle {
  sync: () => void;
  open: () => void;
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

  const close = (restoreFocus = false) => {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.setAttribute("aria-hidden", "true");
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger.focus();
  };

  const sync = () => {
    const status = deps.getStatus();
    const home = deps.getChatPath();
    const workspace = status?.workspace || "";
    const homeKey = home ? deps.projectPathKey(home) : "";
    const workspaceKey = workspace ? deps.projectPathKey(workspace) : "";
    const isNoProject = !workspace || (Boolean(homeKey) && workspaceKey === homeKey);

    label.textContent = isNoProject ? deps.noProjectLabel : baseName(workspace);
    trigger.title = isNoProject ? deps.noProjectLabel : workspace;
    noneButton.classList.toggle("is-active", isNoProject);
    noneButton.setAttribute("aria-pressed", String(isNoProject));

    const query = search.value.trim().toLowerCase();
    const projects = (Array.isArray(status?.projects) ? status.projects : []).filter((project) => {
      if (project.available !== true || project.archivedAt || !project.path) return false;
      if (homeKey && deps.projectPathKey(project.path) === homeKey) return false;
      if (!query) return true;
      const name = (project.name || baseName(project.path)).toLowerCase();
      return name.includes(query) || project.path.toLowerCase().includes(query);
    });

    list.replaceChildren();
    if (!projects.length) {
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
      row.title = projectPath;

      const icon = document.createElement("span");
      icon.className = "task-workspace-item-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = deps.folderIconSvg;

      const itemCopy = document.createElement("span");
      itemCopy.className = "task-workspace-item-copy";
      const title = document.createElement("strong");
      title.textContent = project.name || baseName(projectPath);
      const sub = document.createElement("small");
      sub.textContent = projectPath;
      itemCopy.append(title, sub);

      row.append(icon, itemCopy);
      list.append(row);
    }
  };

  const open = () => {
    search.value = "";
    sync();
    menu.hidden = false;
    menu.setAttribute("aria-hidden", "false");
    trigger.setAttribute("aria-expanded", "true");
    search.focus();
  };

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
    close();
    if (deps.projectPathKey(projectPath) !== deps.projectPathKey(workspace)) {
      void deps.launchProject(projectPath, trigger);
    }
  });

  openFolder.addEventListener("click", () => {
    if (!deps.isReady()) return;
    close();
    deps.openProjectDialog();
  });

  noneButton.addEventListener("click", () => {
    if (!deps.isReady()) return;
    const home = deps.getChatPath();
    const workspace = deps.getStatus()?.workspace || "";
    const isAlreadyHome = !workspace
      || (Boolean(home) && deps.projectPathKey(workspace) === deps.projectPathKey(home));
    close();
    if (isAlreadyHome) {
      deps.showWorkspaceMode("task", false);
      return;
    }
    try {
      window.sessionStorage.setItem("cobun.webui.pendingMode", "task");
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    void deps.launchProject(home, trigger, true);
  });

  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && event.target instanceof Node && !bar.contains(event.target)) {
      close();
    }
  });

  window.addEventListener("cobun:projects-updated", sync);
  window.addEventListener("cobun:workspace-mode-changed", sync);
  sync();
  return { sync, open, close };
}

import { renderUiIcon } from "./WebUiIcon.js";

export const WEB_UI_CLIENT_WORKSPACE_PICKER_SCRIPT =
  `const initTaskWorkspacePicker = () => (${bindTaskWorkspacePicker.toString()})({
  isReady: () => state.ready && !state.busy && !state.sessionChanging && !state.projectLaunchPending,
  getStatus: () => state.status,
  getChatPath: () => decodeURIComponent(document.body.dataset.chatPath || ''),
  projectPathKey,
  launchProject,
  openProjectDialog,
  showWorkspaceMode,
  folderIconSvg: ${JSON.stringify(renderUiIcon("folder"))},
  noProjectLabel: stageCopy("Work without a project", "不在项目中工作", "不在專案中工作"),
  emptySearchLabel: stageCopy("No matching projects", "没有匹配的项目", "沒有符合的專案"),
});\n`;
