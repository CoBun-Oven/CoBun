import { renderUiIcon } from "./WebUiIcon.js";
import type { WebUiLanguage } from "./WebUiCopy.js";

type ArchivedChat = { id: string; title?: string; updatedAt?: string; model?: string };
type Project = {
  id: string;
  name: string;
  path: string;
  archivedAt?: string;
  archivedChats?: ArchivedChat[];
};
export type ArchiveAction = "archive" | "restore" | "restore-chat" | "delete" | "delete-chat";

/** Render active-project archived chats into the unified Settings -> Archived list, grouping automatically when 2+ share a project. */
export function renderArchivedChatsSettings(
  archivedSessions: ArchivedChat[],
  options: {
    projectTitle: string;
    untitledTask: string;
    fallbackRestore: string;
    formatTime?: (iso?: string) => string;
  },
): void {
  const rows = document.getElementById("archivedChatRows");
  if (!rows) return;
  const list = document.getElementById("projectArchiveList");
  const empty = document.getElementById("projectArchiveEmpty");
  const restoreChatLabel = list?.dataset?.restoreChat || list?.dataset?.restoreShort
    || options.fallbackRestore;
  const deleteChatLabel = list?.dataset?.deleteChat || "Delete chat";
  const chatOnly = document.body.dataset.chatOnly === "true";
  const currentProjectArchived = Boolean(
    document.getElementById("appShell")?.classList.contains("project-is-archived"),
  );
  const visible = currentProjectArchived ? [] : archivedSessions;
  const folderSvg =
    '<svg class="ui-icon archive-item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.2C3.5 5.98 4.48 5 5.7 5H9.1C9.85 5 10.55 5.38 10.96 6L11.6 6.95C11.88 7.36 12.34 7.6 12.84 7.6H18.3C19.52 7.6 20.5 8.58 20.5 9.8V16.8C20.5 18.02 19.52 19 18.3 19H5.7C4.48 19 3.5 18.02 3.5 16.8V7.2Z"/></svg>';
  const chatSvg =
    '<svg class="ui-icon archive-item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.42" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.15 0-2.24-.26-3.22-.72L4.5 19.5l1.22-4.46A7.46 7.46 0 0 1 5 11.5a7.5 7.5 0 0 1 15 0Z"/></svg>';
  const restoreSvg =
    '<svg class="ui-icon archive-restore-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.1 5.75 5.35 9.5l3.75 3.75"/><path d="M5.75 9.5h8.6a4.4 4.4 0 1 1 0 8.8H10.4"/></svg>';
  const deleteSvg =
    '<svg class="ui-icon archive-delete-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6.5h14M9.5 6.5V5.25A1.25 1.25 0 0 1 10.75 4h2.5A1.25 1.25 0 0 1 14.5 5.25V6.5M7 6.5l.7 11.2a1.8 1.8 0 0 0 1.8 1.7h5a1.8 1.8 0 0 0 1.8-1.7l.7-11.2"/><path d="M10.25 10.25v5.25M13.75 10.25v5.25" stroke-opacity="0.48"/></svg>';
  const workspacePath = document.getElementById("workspaceFolder")?.textContent?.trim() || "";

  const buildChatRow = (session: ArchivedChat, grouped: boolean) => {
    const row = document.createElement("div");
    row.className = grouped
      ? "archive-restore-row is-chat is-grouped"
      : "archive-restore-row is-chat";
    const labelText = session.title || options.untitledTask;
    const showInlineProject = !grouped && !chatOnly && Boolean(options.projectTitle);
    const lead = document.createElement("span");
    lead.className = "archive-row-lead";
    lead.innerHTML = chatSvg;
    const inline = document.createElement("span");
    inline.className = "archive-row-inline";
    const title = document.createElement("strong");
    title.textContent = labelText;
    inline.append(title);
    if (showInlineProject) {
      const projectTag = document.createElement("span");
      projectTag.className = "archive-row-project";
      projectTag.textContent = options.projectTitle;
      if (workspacePath) projectTag.dataset.pathTip = workspacePath;
      inline.append(projectTag);
    }
    lead.append(inline);
    const actions = document.createElement("span");
    actions.className = "archive-row-actions";
    const restoreBtn = document.createElement("button");
    restoreBtn.type = "button";
    restoreBtn.className = "archive-row-action";
    restoreBtn.dataset.archiveAction = "restore-session";
    restoreBtn.dataset.sessionId = session.id;
    restoreBtn.setAttribute(
      "aria-label",
      restoreChatLabel + " · " + labelText
        + (showInlineProject ? " · " + options.projectTitle : ""),
    );
    restoreBtn.innerHTML = restoreSvg;
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "archive-row-action is-delete";
    deleteBtn.dataset.archiveAction = "delete-session";
    deleteBtn.dataset.sessionId = session.id;
    deleteBtn.setAttribute(
      "aria-label",
      deleteChatLabel + " · " + labelText + (showInlineProject ? " · " + options.projectTitle : ""),
    );
    deleteBtn.innerHTML = deleteSvg;
    actions.append(restoreBtn, deleteBtn);
    row.append(lead, actions);
    return row;
  };

  if (visible.length >= 2 && options.projectTitle && !chatOnly) {
    const group = document.createElement("div");
    group.className = "archive-group";
    const head = document.createElement("div");
    head.className = "archive-group-head";
    head.innerHTML = folderSvg;
    const title = document.createElement("strong");
    title.className = "archive-project-name";
    title.textContent = options.projectTitle;
    if (workspacePath) title.dataset.pathTip = workspacePath;
    head.append(title);
    const items = document.createElement("div");
    items.className = "archive-group-items";
    items.append(...visible.map((session) => buildChatRow(session, true)));
    group.append(head, items);
    rows.replaceChildren(group);
  } else {
    rows.replaceChildren(...visible.map((session) => buildChatRow(session, false)));
  }

  const projectCount = chatOnly ? 0 : Number(list?.dataset.projectCount || 0);
  const total = projectCount + visible.length;
  if (list) list.dataset.chatCount = String(visible.length);
  if (empty) empty.hidden = total > 0;
}

/** Localized controls for instant reversible project archiving and archived-state recovery. */
export function projectArchiveMarkup(language: WebUiLanguage) {
  const t = (en: string, zh: string, tw: string) =>
    language === "en" ? en : language === "zh-TW" ? tw : zh;
  const archive = t("Archive project", "归档项目", "封存專案");
  const restore = t("Restore project", "恢复项目", "還原專案");
  return {
    currentAction:
      `<button type="button" id="archiveCurrentProject" class="registered-project-remove" data-archive-label="${archive}" aria-label="${archive}" hidden>${
        renderUiIcon("archive")
      }</button>`,
    landing: `<section class="archived-workspace" id="archivedWorkspace" hidden>${
      renderUiIcon("archive")
    }<h2>${t("This project is archived", "这个项目已归档", "這個專案已封存")}</h2><p>${
      t("Restore it to continue its chats.", "恢复此项目即可继续聊天。", "還原此專案即可繼續對話。")
    }</p><button type="button" class="secondary-button" id="restoreCurrentProject">${restore}</button></section>`,
    dialog: "",
  };
}

/** Bind instant reversible project archive/restore/remove actions across sidebar and Settings -> Archived. */
export function bindProjectArchive(
  persist: (action: ArchiveAction, id: string, sessionId?: string) => Promise<void>,
  ui: {
    ready: () => boolean;
    pending: (value: boolean) => void;
    reload: () => Promise<unknown>;
    switchProject?: (path: string) => Promise<boolean>;
    restoreSession?: (sessionId: string) => Promise<unknown> | void;
    deleteSession?: (sessionId: string) => Promise<unknown> | void;
    success: (action: ArchiveAction) => void;
    error: (message: string) => void;
  },
) {
  const get = (id: string) => document.getElementById(id)!;
  const list = get("projectArchiveList");
  const landing = get("archivedWorkspace");
  const rows = get("projectArchiveRows");
  const chatRows = document.getElementById("archivedChatRows");
  const empty = document.getElementById("projectArchiveEmpty");
  const currentButton = get("archiveCurrentProject") as HTMLButtonElement;
  const restore = get("restoreCurrentProject");
  let entries: Array<Project & { available?: boolean }> = [];
  let currentId = "";

  // Single-line Warm Porcelain frosted path tooltip mounted on document.body (avoids nested backdrop-filter).
  const pathTip = document.createElement("div");
  pathTip.className = "archive-path-tooltip";
  pathTip.id = "archivePathTooltip";
  pathTip.setAttribute("role", "tooltip");
  pathTip.hidden = true;
  document.body.append(pathTip);
  let activeTipTarget: HTMLElement | null = null;
  const hidePathTip = () => {
    activeTipTarget = null;
    pathTip.hidden = true;
  };
  const showPathTip = (target: HTMLElement) => {
    const text = (target.dataset.pathTip || "").trim();
    if (!text) return hidePathTip();
    activeTipTarget = target;
    pathTip.textContent = text;
    pathTip.hidden = false;
    const rect = target.getBoundingClientRect();
    const tipRect = pathTip.getBoundingClientRect();
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - tipRect.width - 12));
    const placeAbove = rect.top - tipRect.height - 8 >= 12;
    const top = placeAbove ? rect.top - 7 : rect.bottom + 7;
    pathTip.classList.toggle("is-below", !placeAbove);
    pathTip.style.left = Math.round(left) + "px";
    pathTip.style.top = Math.round(top) + "px";
  };
  list.addEventListener("pointerover", (event) => {
    if ((event as PointerEvent).pointerType === "touch") return;
    const target = (event.target as Element | null)?.closest<HTMLElement>("[data-path-tip]");
    if (target) showPathTip(target);
    else hidePathTip();
  });
  list.addEventListener("pointerout", (event) => {
    if (!activeTipTarget) return;
    const related = (event as PointerEvent).relatedTarget as Element | null;
    if (related?.closest?.("[data-path-tip]") === activeTipTarget) return;
    hidePathTip();
  });
  list.addEventListener("scroll", hidePathTip, { passive: true, capture: true });

  // Two-click in-place crimson confirmation on trash buttons (zero modal).
  let armedDeleteBtn: HTMLButtonElement | null = null;
  let armedDeleteTimer: ReturnType<typeof setTimeout> | undefined;
  const disarmDelete = () => {
    if (armedDeleteTimer) clearTimeout(armedDeleteTimer);
    armedDeleteTimer = undefined;
    if (armedDeleteBtn) {
      armedDeleteBtn.classList.remove("is-confirming");
      delete armedDeleteBtn.dataset.confirmDelete;
      if (armedDeleteBtn.dataset.baseAriaLabel) {
        armedDeleteBtn.setAttribute("aria-label", armedDeleteBtn.dataset.baseAriaLabel);
      }
      armedDeleteBtn = null;
    }
  };
  const armOrConfirmDelete = (button: HTMLButtonElement): boolean => {
    if (button.dataset.confirmDelete === "true") {
      disarmDelete();
      return true;
    }
    disarmDelete();
    armedDeleteBtn = button;
    button.dataset.baseAriaLabel = button.getAttribute("aria-label") || "";
    button.dataset.confirmDelete = "true";
    button.classList.add("is-confirming");
    const confirmText = list.dataset.confirmDelete || "Confirm delete";
    button.setAttribute("aria-label", confirmText);
    armedDeleteTimer = setTimeout(disarmDelete, 3500);
    return false;
  };
  document.addEventListener("pointerdown", (event) => {
    if (!armedDeleteBtn) return;
    if (
      (event.target as Element | null)?.closest?.("button.archive-row-action.is-delete")
      === armedDeleteBtn
    ) {
      return;
    }
    disarmDelete();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hidePathTip();
      disarmDelete();
    }
  });

  async function mutate(action: ArchiveAction, id: string, sessionId?: string) {
    hidePathTip();
    disarmDelete();
    const chatPath = decodeURIComponent(document.body?.dataset?.chatPath || "");
    const nextProject = (action === "archive" || action === "delete") && id === currentId
      ? entries.find(
        p =>
          p.id !== id
          && !p.archivedAt
          && p.available !== false
          && Boolean(p.path)
          && p.path !== chatPath,
      )
      : undefined;
    ui.pending(true);
    try {
      await persist(action, id, sessionId);
      if (nextProject && ui.switchProject) {
        try {
          if (await ui.switchProject(nextProject.path)) return;
        } catch {
          // Fall back to reloading the current workspace if switching fails.
        }
      }
      await ui.reload();
    } catch (error) {
      ui.error(error instanceof Error ? error.message : String(error));
      return;
    } finally {
      ui.pending(false);
    }
    ui.success(action);
    if (action === "archive") {
      (landing.hidden ? get("newProjectButton") : restore)?.focus();
    } else if (document.getElementById("inspector")?.classList.contains("is-open")) {
      (rows.querySelector<HTMLButtonElement>("button.archive-row-action")
        ?? chatRows?.querySelector<HTMLButtonElement>("button.archive-row-action")
        ?? get("settingsArchived"))?.focus();
    } else if (id === currentId) {
      get("projectToggle").focus();
    } else {
      const restored = Array.from(
        document.querySelectorAll<HTMLElement>(".sidebar [data-project-action='archive']"),
      )
        .find(button => button.dataset.projectId === id)?.parentElement?.querySelector<
        HTMLButtonElement
      >("[data-project-path]");
      (restored ?? get("newProjectButton")).focus();
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && ui.ready()) void ui.reload().catch(() => {});
  });
  function request(id: string) {
    const project = entries.find(p => p.id === id);
    if (!ui.ready() || !project || project.archivedAt) return;
    void mutate("archive", id);
  }
  currentButton.addEventListener("click", () => request(currentId));
  restore.addEventListener("click", () => {
    if (ui.ready() && currentId) void mutate("restore", currentId);
  });
  chatRows?.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>(
      "button.archive-row-action",
    );
    if (!button || !ui.ready()) return;
    const sessionId = button.dataset.sessionId;
    if (!sessionId) return;
    if (button.dataset.archiveAction === "delete-session") {
      if (!armOrConfirmDelete(button)) return;
      hidePathTip();
      void ui.deleteSession?.(sessionId);
      return;
    }
    disarmDelete();
    hidePathTip();
    void ui.restoreSession?.(sessionId);
  });
  rows.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>(
      "button.archive-row-action",
    );
    if (!button || !ui.ready()) return;
    const actionKind = button.dataset.archiveAction;
    if (actionKind === "delete-chat") {
      if (!armOrConfirmDelete(button)) return;
      const chatProjectId = button.dataset.projectId;
      const sessionId = button.dataset.sessionId;
      if (chatProjectId && sessionId) void mutate("delete-chat", chatProjectId, sessionId);
      return;
    }
    if (actionKind === "delete-project") {
      if (!armOrConfirmDelete(button)) return;
      const id = button.dataset.id;
      if (id) void mutate("delete", id);
      return;
    }
    disarmDelete();
    const chatProjectId = button.dataset.projectId;
    const sessionId = button.dataset.sessionId;
    if (chatProjectId && sessionId) {
      void mutate("restore-chat", chatProjectId, sessionId);
      return;
    }
    const id = button.dataset.id;
    if (id) void mutate("restore", id);
  });
  let signature = "";
  return {
    request,
    setBusy(busy: boolean) {
      currentButton.disabled = busy;
      (restore as HTMLButtonElement).disabled = busy;
      for (const button of rows.querySelectorAll("button")) button.disabled = busy;
      for (const button of chatRows?.querySelectorAll("button") ?? []) button.disabled = busy;
    },
    render(projects: Project[], id?: string) {
      entries = projects;
      currentId = id ?? "";
      const current = entries.find(p => p.id === currentId);
      currentButton.hidden = !current || !!current.archivedAt;
      const baseArchiveLabel = currentButton.dataset.archiveLabel || "Archive project";
      currentButton.setAttribute(
        "aria-label",
        baseArchiveLabel + (current ? " · " + current.name : ""),
      );
      landing.hidden = !current?.archivedAt;
      get("appShell").classList.toggle("project-is-archived", !landing.hidden);
      const chatOnly = document.body.dataset.chatOnly === "true";
      const archived = entries.filter(p => p.archivedAt);
      const activeWithChats = entries.filter(
        p =>
          !p.archivedAt
          && p.id !== currentId
          && Array.isArray(p.archivedChats)
          && p.archivedChats.length > 0,
      );
      const otherChatCount = activeWithChats.reduce(
        (sum, p) => sum + (p.archivedChats?.length || 0),
        0,
      );
      const projectCount = chatOnly ? 0 : archived.length + otherChatCount;
      const chatCount = current?.archivedAt ? 0 : Number(list.dataset.chatCount || 0);
      list.dataset.projectCount = String(projectCount);
      if (current?.archivedAt) list.dataset.chatCount = "0";
      const total = projectCount + chatCount;
      if (empty) empty.hidden = total > 0;
      const next = JSON.stringify([
        archived.map(p => [
          p.id,
          p.name,
          p.path,
          (p.archivedChats || []).map(c => [c.id, c.title || ""]),
        ]),
        activeWithChats.map(p => [
          p.id,
          p.name,
          p.path,
          (p.archivedChats || []).map(c => [c.id, c.title || ""]),
        ]),
      ]);
      if (next === signature) return;
      signature = next;
      hidePathTip();
      disarmDelete();
      const activeEl = document.activeElement as HTMLElement | null;
      const focusKey = activeEl?.dataset.sessionId
        ? (activeEl.dataset.archiveAction || "r") + ":" + (activeEl.dataset.projectId || "") + ":"
          + activeEl.dataset.sessionId
        : activeEl?.dataset.id
        ? (activeEl.dataset.archiveAction || "r") + ":" + activeEl.dataset.id
        : "";
      const folderSvg =
        '<svg class="ui-icon archive-item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.2C3.5 5.98 4.48 5 5.7 5H9.1C9.85 5 10.55 5.38 10.96 6L11.6 6.95C11.88 7.36 12.34 7.6 12.84 7.6H18.3C19.52 7.6 20.5 8.58 20.5 9.8V16.8C20.5 18.02 19.52 19 18.3 19H5.7C4.48 19 3.5 18.02 3.5 16.8V7.2Z"/></svg>';
      const chatSvg =
        '<svg class="ui-icon archive-item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.42" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.15 0-2.24-.26-3.22-.72L4.5 19.5l1.22-4.46A7.46 7.46 0 0 1 5 11.5a7.5 7.5 0 0 1 15 0Z"/></svg>';
      const restoreSvg =
        '<svg class="ui-icon archive-restore-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.1 5.75 5.35 9.5l3.75 3.75"/><path d="M5.75 9.5h8.6a4.4 4.4 0 1 1 0 8.8H10.4"/></svg>';
      const deleteSvg =
        '<svg class="ui-icon archive-delete-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6.5h14M9.5 6.5V5.25A1.25 1.25 0 0 1 10.75 4h2.5A1.25 1.25 0 0 1 14.5 5.25V6.5M7 6.5l.7 11.2a1.8 1.8 0 0 0 1.8 1.7h5a1.8 1.8 0 0 0 1.8-1.7l.7-11.2"/><path d="M10.25 10.25v5.25M13.75 10.25v5.25" stroke-opacity="0.48"/></svg>';
      const untitled = list.dataset.untitled || "Untitled chat";
      const restoreProjectLabel = list.dataset.restoreProject || restore.textContent || "Restore";
      const restoreChatLabel = list.dataset.restoreChat || list.dataset.restoreShort || "Restore";
      const deleteProjectLabel = list.dataset.deleteProject || "Delete project";
      const deleteChatLabel = list.dataset.deleteChat || "Delete chat";

      const buildProjectChatRow = (project: Project, chat: ArchivedChat, grouped: boolean) => {
        const item = document.createElement("div");
        item.className = grouped
          ? "archive-restore-row is-chat is-grouped"
          : "archive-restore-row is-chat";
        const chatTitle = chat.title || untitled;
        const itemLead = document.createElement("span");
        itemLead.className = "archive-row-lead";
        itemLead.innerHTML = chatSvg;
        const inline = document.createElement("span");
        inline.className = "archive-row-inline";
        const itemTitle = document.createElement("strong");
        itemTitle.textContent = chatTitle;
        inline.append(itemTitle);
        if (!grouped) {
          const projectTag = document.createElement("span");
          projectTag.className = "archive-row-project";
          projectTag.textContent = project.name;
          projectTag.dataset.pathTip = project.path;
          inline.append(projectTag);
        }
        itemLead.append(inline);
        const actions = document.createElement("span");
        actions.className = "archive-row-actions";
        const restoreAction = document.createElement("button");
        restoreAction.type = "button";
        restoreAction.className = "archive-row-action";
        restoreAction.dataset.archiveAction = "restore-chat";
        restoreAction.dataset.projectId = project.id;
        restoreAction.dataset.sessionId = chat.id;
        restoreAction.setAttribute(
          "aria-label",
          restoreChatLabel + " · " + chatTitle + (grouped ? "" : " · " + project.name),
        );
        restoreAction.innerHTML = restoreSvg;
        const deleteAction = document.createElement("button");
        deleteAction.type = "button";
        deleteAction.className = "archive-row-action is-delete";
        deleteAction.dataset.archiveAction = "delete-chat";
        deleteAction.dataset.projectId = project.id;
        deleteAction.dataset.sessionId = chat.id;
        deleteAction.setAttribute(
          "aria-label",
          deleteChatLabel + " · " + chatTitle + (grouped ? "" : " · " + project.name),
        );
        deleteAction.innerHTML = deleteSvg;
        actions.append(restoreAction, deleteAction);
        item.append(itemLead, actions);
        return item;
      };

      const nodes: HTMLElement[] = [];
      for (const project of archived) {
        const chats = Array.isArray(project.archivedChats) ? project.archivedChats : [];
        const header = document.createElement("div");
        header.className = chats.length > 0
          ? "archive-restore-row is-group-header"
          : "archive-restore-row";
        const lead = document.createElement("span");
        lead.className = "archive-row-lead";
        lead.innerHTML = folderSvg;
        const name = document.createElement("strong");
        name.className = "archive-project-name";
        name.textContent = project.name;
        name.dataset.pathTip = project.path;
        lead.append(name);
        const actions = document.createElement("span");
        actions.className = "archive-row-actions";
        const restoreAction = document.createElement("button");
        restoreAction.type = "button";
        restoreAction.className = "archive-row-action";
        restoreAction.dataset.archiveAction = "restore-project";
        restoreAction.dataset.id = project.id;
        restoreAction.setAttribute(
          "aria-label",
          restoreProjectLabel + " · " + project.name + " · " + project.path,
        );
        restoreAction.innerHTML = restoreSvg;
        const deleteAction = document.createElement("button");
        deleteAction.type = "button";
        deleteAction.className = "archive-row-action is-delete";
        deleteAction.dataset.archiveAction = "delete-project";
        deleteAction.dataset.id = project.id;
        deleteAction.setAttribute(
          "aria-label",
          deleteProjectLabel + " · " + project.name + " · " + project.path,
        );
        deleteAction.innerHTML = deleteSvg;
        actions.append(restoreAction, deleteAction);
        header.append(lead, actions);
        if (chats.length === 0) {
          nodes.push(header);
          continue;
        }
        const group = document.createElement("div");
        group.className = "archive-group";
        const items = document.createElement("div");
        items.className = "archive-group-items";
        for (const chat of chats) {
          items.append(buildProjectChatRow(project, chat, true));
        }
        group.append(header, items);
        nodes.push(group);
      }

      for (const project of activeWithChats) {
        const chats = project.archivedChats || [];
        if (chats.length >= 2) {
          const group = document.createElement("div");
          group.className = "archive-group";
          const head = document.createElement("div");
          head.className = "archive-group-head";
          head.innerHTML = folderSvg;
          const title = document.createElement("strong");
          title.className = "archive-project-name";
          title.textContent = project.name;
          title.dataset.pathTip = project.path;
          head.append(title);
          const items = document.createElement("div");
          items.className = "archive-group-items";
          for (const chat of chats) {
            items.append(buildProjectChatRow(project, chat, true));
          }
          group.append(head, items);
          nodes.push(group);
        } else if (chats.length === 1) {
          nodes.push(buildProjectChatRow(project, chats[0], false));
        }
      }

      rows.replaceChildren(...nodes);
      if (focusKey) {
        const restoredFocus = Array.from(rows.querySelectorAll<HTMLButtonElement>("button")).find(
          b =>
            (b.dataset.sessionId
              ? (b.dataset.archiveAction || "r") + ":" + (b.dataset.projectId || "") + ":"
                + b.dataset.sessionId
              : (b.dataset.archiveAction || "r") + ":" + (b.dataset.id || "")) === focusKey,
        );
        (restoredFocus ?? get("settingsArchived"))?.focus();
      }
    },
  };
}
