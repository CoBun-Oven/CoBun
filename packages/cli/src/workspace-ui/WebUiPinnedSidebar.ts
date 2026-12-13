type PreviewChat = { id: string; title?: string; pinned?: boolean };
type SidebarProject = {
  id: string;
  name?: string;
  path: string;
  available?: boolean;
  pinnedAt?: string;
  archivedAt?: string;
  recentChats?: PreviewChat[];
  pinnedChats?: PreviewChat[];
};
type SidebarSession = { id: string; title?: string; pinned?: boolean; archived?: boolean };

/** Manage the Task-mode sidebar Pinned section for projects (with their chats) and individual chats. */
export function createPinnedSidebar(deps: {
  persist: (
    action: "pin" | "unpin" | "unpin-chat",
    projectId: string,
    sessionId?: string,
  ) => Promise<void>;
  archiveProject: (projectId: string) => void;
  ready: () => boolean;
  pending: (busy: boolean) => void;
  reload: () => Promise<unknown>;
  error: (message: string) => void;
  projectPathKey: (path: string) => string;
  workspaceName: (path?: string) => string;
}) {
  const section = document.getElementById("pinnedSection");
  const body = document.getElementById("pinnedSectionBody");
  const currentSlot = document.getElementById("pinnedCurrentSlot");
  const currentChatsWrap = document.getElementById("pinnedCurrentChatsWrap");
  const currentFolder = document.getElementById("pinnedCurrentFolder");
  const currentChatsHost = document.getElementById("pinnedCurrentChats");
  const otherHost = document.getElementById("pinnedOtherProjects");
  const projectHeading = document.querySelector(".project-heading");
  const projectSection = document.getElementById("projectSection");
  const recentProjects = document.getElementById("recentProjectsShell");
  const standaloneTasks = () => document.body.classList.contains("task-no-project");
  const pinCurrentBtn = document.getElementById("pinCurrentProject") as HTMLButtonElement | null;

  const folderSvg =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.2C3.5 5.98 4.48 5 5.7 5H9.1C9.85 5 10.55 5.38 10.96 6L11.6 6.95C11.88 7.36 12.34 7.6 12.84 7.6H18.3C19.52 7.6 20.5 8.58 20.5 9.8V16.8C20.5 18.02 19.52 19 18.3 19H5.7C4.48 19 3.5 18.02 3.5 16.8V7.2Z"/></svg>';
  const pinSvg =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.8 4.7 19.3 9.2"/><path class="pin-body" d="M15.5 5.4 12.5 8.4q-2.3-.2-4.3 1.4l6 6q1.6-2 1.4-4.3l3-3"/><path d="m11.2 12.8-6 6"/></svg>';
  const archiveSvg =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.42" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.75" y="4.75" width="16.5" height="3.75" rx="1.3"/><path d="M5.25 8.5v8.45A2.05 2.05 0 0 0 7.3 19h9.4a2.05 2.05 0 0 0 2.05-2.05V8.5"/><path d="M9.6 12.6h4.8" stroke-opacity="0.48"/></svg>';

  const label = (key: string, fallback: string) => section?.dataset?.[key] || fallback;
  const isChatMode = () =>
    document.body.dataset.mode === "chat" || document.body.dataset.chatOnly === "true";

  let currentPinned = false;
  let hasOtherPinned = false;
  let hasCurrentPinnedChats = false;
  let otherSignature = "";
  let lastProjects: SidebarProject[] = [];
  let lastWorkspace = "";
  let lastProjectId: string | undefined;

  const updateVisibility = () => {
    if (!section) return;
    section.hidden = isChatMode() || !(currentPinned || hasOtherPinned || hasCurrentPinnedChats);
  };

  async function mutatePin(
    action: "pin" | "unpin" | "unpin-chat",
    projectId: string,
    sessionId?: string,
  ) {
    if (!deps.ready() || !projectId) return;
    deps.pending(true);
    try {
      await deps.persist(action, projectId, sessionId);
      await deps.reload();
    } catch (err) {
      deps.error(err instanceof Error ? err.message : String(err));
    } finally {
      deps.pending(false);
    }
  }

  const syncProjects = (
    projects: SidebarProject[],
    currentWorkspace: string,
    currentProjectId?: string,
  ) => {
    lastProjects = Array.isArray(projects) ? projects : [];
    lastWorkspace = currentWorkspace || "";
    lastProjectId = currentProjectId;
    const chatMode = isChatMode();
    const currentKey = deps.projectPathKey(lastWorkspace);
    const chatPath = decodeURIComponent(document.body.dataset.chatPath || "");
    const current = lastProjects.find(
      p =>
        p.id === currentProjectId
        || (currentKey && deps.projectPathKey(p.path || "") === currentKey),
    );
    currentPinned = !chatMode && Boolean(current && !current.archivedAt && current.pinnedAt);

    if (pinCurrentBtn) {
      pinCurrentBtn.hidden = chatMode || !current || Boolean(current.archivedAt);
      pinCurrentBtn.dataset.projectAction = currentPinned ? "unpin" : "pin";
      pinCurrentBtn.dataset.projectId = current?.id || "";
      pinCurrentBtn.classList.toggle("is-pinned-action", currentPinned);
      pinCurrentBtn.setAttribute("aria-pressed", currentPinned ? "true" : "false");
      const pinLabel = currentPinned
        ? label("unpinProject", "Unpin project")
        : label("pinProject", "Pin project");
      pinCurrentBtn.setAttribute(
        "aria-label",
        pinLabel + (current?.name ? ": " + current.name : ""),
      );
    }

    if (projectSection && currentSlot && projectHeading) {
      if (currentPinned && projectSection.parentElement !== currentSlot) {
        currentSlot.append(projectSection);
      } else if (!currentPinned) {
        const anchor = standaloneTasks() && recentProjects ? recentProjects : projectHeading;
        if (projectSection.previousElementSibling !== anchor) anchor.after(projectSection);
        if (standaloneTasks())
          projectSection.setAttribute("aria-labelledby", "standaloneTasksHeading");
        else projectSection.removeAttribute("aria-labelledby");
      }
    }

    if (!otherHost) return;
    if (chatMode) {
      hasOtherPinned = false;
      hasCurrentPinnedChats = false;
      if (currentChatsWrap) currentChatsWrap.hidden = true;
      if (otherSignature !== "chat") {
        otherSignature = "chat";
        otherHost.replaceChildren();
      }
      updateVisibility();
      return;
    }

    const others = lastProjects.filter(
      p =>
        p.available === true
        && !p.archivedAt
        && p.id !== current?.id
        && deps.projectPathKey(p.path || "") !== currentKey
        && p.path !== chatPath,
    );
    const pinnedProjects = others
      .filter(p => Boolean(p.pinnedAt))
      .sort((a, b) => Date.parse(b.pinnedAt || "") - Date.parse(a.pinnedAt || ""));
    const projectsWithPinnedChats = others.filter(
      p => !p.pinnedAt && Array.isArray(p.pinnedChats) && p.pinnedChats.length > 0,
    );
    hasOtherPinned = pinnedProjects.length > 0 || projectsWithPinnedChats.length > 0;
    const sig = JSON.stringify([
      pinnedProjects.map(p => [
        p.id,
        p.name,
        p.path,
        (p.recentChats || []).map(c => [c.id, c.title || ""]),
      ]),
      projectsWithPinnedChats.map(p => [
        p.id,
        p.name,
        p.path,
        (p.pinnedChats || []).map(c => [c.id, c.title || ""]),
      ]),
    ]);
    if (sig === otherSignature) {
      updateVisibility();
      return;
    }
    otherSignature = sig;
    const nodes: HTMLElement[] = [];
    const openPrefix = label("openProject", "Open project: ");
    const unpinProjectLabel = label("unpinProject", "Unpin project");
    const unpinChatLabel = label("unpinChat", "Unpin");
    const archiveProjectLabel = label("archiveProject", "Archive project");
    const untitled = label("untitled", "Untitled chat");

    for (const project of pinnedProjects) {
      const group = document.createElement("div");
      group.className = "pinned-project-group";
      const row = document.createElement("div");
      row.className = "registered-project is-pinned-project";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "registered-project-open";
      openBtn.dataset.projectPath = project.path;
      const nameText = project.name || deps.workspaceName(project.path);
      openBtn.setAttribute("aria-label", openPrefix + nameText);
      openBtn.dataset.sidebarTip = project.path;
      openBtn.setAttribute("aria-description", project.path);
      const icon = document.createElement("span");
      icon.className = "registered-project-icon project-folder-icon";
      icon.innerHTML = folderSvg;
      const copyNode = document.createElement("span");
      copyNode.className = "project-copy";
      const strong = document.createElement("strong");
      strong.textContent = nameText;
      copyNode.append(strong);
      openBtn.append(icon, copyNode);
      const unpinBtn = document.createElement("button");
      unpinBtn.type = "button";
      unpinBtn.className = "registered-project-pin is-pinned-action";
      unpinBtn.dataset.projectAction = "unpin";
      unpinBtn.dataset.projectId = project.id;
      unpinBtn.setAttribute("aria-label", unpinProjectLabel + ": " + nameText);
      unpinBtn.innerHTML = pinSvg;
      const archiveBtn = document.createElement("button");
      archiveBtn.type = "button";
      archiveBtn.className = "registered-project-remove";
      archiveBtn.dataset.projectAction = "archive";
      archiveBtn.dataset.projectId = project.id;
      archiveBtn.setAttribute("aria-label", archiveProjectLabel + ": " + nameText);
      archiveBtn.innerHTML = archiveSvg;
      row.append(openBtn, unpinBtn, archiveBtn);
      group.append(row);
      const chats = Array.isArray(project.recentChats) ? project.recentChats : [];
      if (chats.length > 0) {
        const chatList = document.createElement("div");
        chatList.className = "pinned-project-chats";
        for (const chat of chats) {
          const chatBtn = document.createElement("button");
          chatBtn.type = "button";
          chatBtn.className = "pinned-chat-preview";
          chatBtn.dataset.projectPath = project.path;
          chatBtn.dataset.projectSessionId = chat.id;
          const titleText = chat.title || untitled;
          chatBtn.textContent = titleText;
          chatBtn.dataset.sidebarTip = titleText;
          chatList.append(chatBtn);
        }
        group.append(chatList);
      }
      nodes.push(group);
    }

    for (const project of projectsWithPinnedChats) {
      const group = document.createElement("div");
      group.className = "pinned-project-group is-chat-only-group";
      const row = document.createElement("div");
      row.className = "registered-project";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "registered-project-open";
      openBtn.dataset.projectPath = project.path;
      const nameText = project.name || deps.workspaceName(project.path);
      openBtn.setAttribute("aria-label", openPrefix + nameText);
      openBtn.dataset.sidebarTip = project.path;
      openBtn.setAttribute("aria-description", project.path);
      const icon = document.createElement("span");
      icon.className = "registered-project-icon project-folder-icon";
      icon.innerHTML = folderSvg;
      const copyNode = document.createElement("span");
      copyNode.className = "project-copy";
      const strong = document.createElement("strong");
      strong.textContent = nameText;
      copyNode.append(strong);
      openBtn.append(icon, copyNode);
      row.append(openBtn);
      group.append(row);
      const chatList = document.createElement("div");
      chatList.className = "pinned-project-chats";
      for (const chat of project.pinnedChats || []) {
        const chatRow = document.createElement("div");
        chatRow.className = "pinned-chat-row";
        const chatBtn = document.createElement("button");
        chatBtn.type = "button";
        chatBtn.className = "pinned-chat-preview";
        chatBtn.dataset.projectPath = project.path;
        chatBtn.dataset.projectSessionId = chat.id;
        const titleText = chat.title || untitled;
        chatBtn.textContent = titleText;
        chatBtn.dataset.sidebarTip = titleText;
        const unpinBtn = document.createElement("button");
        unpinBtn.type = "button";
        unpinBtn.className = "session-action session-pin-trigger is-pinned-action";
        unpinBtn.dataset.projectAction = "unpin-chat";
        unpinBtn.dataset.projectId = project.id;
        unpinBtn.dataset.sessionId = chat.id;
        unpinBtn.setAttribute("aria-label", unpinChatLabel + ": " + titleText);
        unpinBtn.innerHTML = pinSvg;
        chatRow.append(chatBtn, unpinBtn);
        chatList.append(chatRow);
      }
      group.append(chatList);
      nodes.push(group);
    }

    otherHost.replaceChildren(...nodes);
    updateVisibility();
  };

  return {
    chatHost: () => currentChatsHost,
    isCurrentPinned: () => currentPinned && !isChatMode(),
    mutate: (action: "pin" | "unpin" | "unpin-chat", projectId: string, sessionId?: string) => {
      void mutatePin(action, projectId, sessionId);
    },
    attachChatPin(
      actions: HTMLElement,
      session: SidebarSession,
      isPinned: boolean,
      archived: boolean,
      copy: { pinSession?: string; unpinSession?: string },
    ) {
      if (archived || isChatMode()) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "session-action session-pin-trigger" + (isPinned ? " is-pinned-action" : "");
      btn.dataset.sessionAction = isPinned ? "unpin" : "pin";
      btn.dataset.sessionId = session.id;
      const text = isPinned ? copy.unpinSession || "Unpin" : copy.pinSession || "Pin";
      btn.setAttribute("aria-label", text);
      btn.innerHTML = pinSvg;
      actions.append(btn);
    },
    attachProjectPin(row: HTMLElement, project: SidebarProject) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "registered-project-pin";
      btn.dataset.projectAction = "pin";
      btn.dataset.projectId = project.id || "";
      btn.setAttribute(
        "aria-label",
        label("pinProject", "Pin project") + ": " + (project.name || "CoBun"),
      );
      btn.innerHTML = pinSvg;
      const remove = row.querySelector(".registered-project-remove");
      if (remove) row.insertBefore(btn, remove);
      else row.append(btn);
    },
    syncProjects,
    syncCurrentChats(count: number) {
      const chatMode = isChatMode();
      hasCurrentPinnedChats = !chatMode && count > 0;
      if (currentChatsWrap) currentChatsWrap.hidden = !hasCurrentPinnedChats;
      const showFolder = hasCurrentPinnedChats && !standaloneTasks();
      if (currentFolder) {
        currentFolder.hidden = !showFolder;
        currentFolder.dataset.sidebarTip = showFolder ? lastWorkspace : "";
        currentFolder.setAttribute("aria-description", currentFolder.dataset.sidebarTip);
        if (showFolder) {
          const nameText = deps.workspaceName(lastWorkspace);
          currentFolder.innerHTML = '<span class="registered-project-icon project-folder-icon">'
            + folderSvg
            + '</span><span class="project-copy"><strong></strong></span>';
          const strong = currentFolder.querySelector("strong");
          if (strong) strong.textContent = nameText;
        }
      }
      if (currentChatsHost) {
        currentChatsHost.classList.toggle("is-indented", showFolder);
      }
      updateVisibility();
    },
    bind(
      handleSessionClick: (event: MouseEvent) => void,
      launchProject: (path: string, trigger?: HTMLElement | null) => Promise<void>,
    ) {
      window.addEventListener("cobun:workspace-mode-changed", () => {
        syncProjects(lastProjects, lastWorkspace, lastProjectId);
      });
      pinCurrentBtn?.addEventListener("click", () => {
        const act = pinCurrentBtn.dataset.projectAction;
        const id = pinCurrentBtn.dataset.projectId;
        if ((act === "pin" || act === "unpin") && id) void mutatePin(act, id);
      });
      currentFolder?.addEventListener("click", () => {
        const pt = document.getElementById("projectToggle");
        if (pt?.getAttribute("aria-expanded") === "false") pt.click();
        pt?.scrollIntoView({ block: "nearest" });
      });
      body?.addEventListener("click", (event) => {
        const target = event.target as Element | null;
        if (!target || (projectSection && projectSection.contains(target))) return;
        if (currentChatsHost && currentChatsHost.contains(target)) {
          handleSessionClick(event);
          return;
        }
        if (!deps.ready()) return;
        const actionBtn = target.closest<HTMLElement>("[data-project-action]");
        if (actionBtn) {
          const act = actionBtn.dataset.projectAction;
          const id = actionBtn.dataset.projectId || "";
          if (act === "archive" && id) deps.archiveProject(id);
          else if ((act === "pin" || act === "unpin") && id) void mutatePin(act, id);
          else if (act === "unpin-chat" && id && actionBtn.dataset.sessionId) {
            void mutatePin("unpin-chat", id, actionBtn.dataset.sessionId);
          }
          return;
        }
        const openBtn = target.closest<HTMLElement>("[data-project-path]");
        if (openBtn?.dataset.projectPath) void launchProject(openBtn.dataset.projectPath, openBtn);
      });
    },
  };
}
