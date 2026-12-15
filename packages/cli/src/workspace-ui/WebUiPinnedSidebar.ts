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
  saveExpansion: (projectExpansion: Array<[string, boolean]>) => Promise<unknown>;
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
  const folderOpenSvg = document.querySelector("#projectToggle .folder-state-open")?.innerHTML
    || folderSvg;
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

  // Folder disclosure is independent of the active process and of the pin order.
  const expansion = new Map<string, boolean>();
  let initialized = false;
  const snapshotExpansion = (targetPath?: string) => {
    const result = new Map(expansion);
    for (const project of lastProjects) {
      if (targetPath && deps.projectPathKey(project.path) === deps.projectPathKey(targetPath))
        result.set(project.id, true);
    }
    return [...result].slice(-200);
  };
  const remember = (id: string | undefined, open: boolean) => {
    if (!id || id.length > 64) return;
    expansion.delete(id);
    expansion.set(id, open);
    void deps.saveExpansion(snapshotExpansion()).catch(() => {});
  };
  let running: string[] = [];
  let runningLabel = "";
  const pinnedKey = (id: string) => "pins_" + id.slice(0, 59);
  const previewSignature = (chats: PreviewChat[] = []) =>
    chats.map(chat => [chat.id, chat.title || "", running.includes(chat.id)]);
  const previewButton = (project: SidebarProject, chat: PreviewChat) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pinned-chat-preview";
    button.dataset.projectPath = project.path;
    button.dataset.projectSessionId = chat.id;
    button.dataset.orderScope = "project:" + project.id;
    button.dataset.orderId = chat.id;
    button.textContent = chat.title || label("untitled", "Untitled chat");
    button.dataset.sidebarTip = button.textContent;
    if (running.includes(chat.id)) {
      button.classList.add("is-running");
      button.setAttribute("aria-description", runningLabel);
    }
    return button;
  };
  const projectRow = (project: SidebarProject, hint?: string) => {
    const row = document.createElement("div");
    row.className = "registered-project" + (project.pinnedAt ? " is-pinned-project" : "");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "registered-project-open";
    button.dataset.projectPath = project.path;
    const name = project.name || deps.workspaceName(project.path);
    button.setAttribute("aria-label", name);
    button.dataset.sidebarTip = project.path;
    button.setAttribute("aria-description", project.path);
    const icon = document.createElement("span");
    icon.className = "registered-project-icon project-folder-icon";
    icon.innerHTML = folderSvg;
    const copyNode = document.createElement("span");
    copyNode.className = "project-copy";
    const strong = document.createElement("strong");
    strong.textContent = name;
    copyNode.append(strong);
    if (hint) {
      const path = document.createElement("small");
      path.textContent = hint;
      copyNode.append(path);
    }
    button.append(icon, copyNode);
    row.append(button);
    return row;
  };
  function bindFolder(
    row: HTMLElement,
    project: SidebarProject,
    list: HTMLElement,
    pinnedOnly = false,
  ) {
    const toggle = row.querySelector<HTMLButtonElement>(".registered-project-open")!;
    toggle.classList.add("project-disclosure");
    const key = pinnedOnly ? pinnedKey(project.id) : project.id;
    list.id = "project-chats-" + key;
    toggle.setAttribute("aria-controls", list.id);
    const icon = toggle.querySelector<HTMLElement>(".project-folder-icon")!;
    const show = (open: boolean) => {
      list.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      icon.innerHTML = open ? folderOpenSvg : folderSvg;
    };
    show(expansion.get(key) ?? (pinnedOnly || Boolean(project.pinnedAt)));
    toggle.addEventListener("click", event => {
      event.stopPropagation();
      show(list.hidden === true);
      remember(key, !list.hidden);
    });
  }
  const projectGroup = (project: SidebarProject, hint?: string) => {
    const row = projectRow(project, hint);
    const name = project.name || deps.workspaceName(project.path);
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "registered-project-pin" + (project.pinnedAt ? " is-pinned-action" : "");
    pin.dataset.projectAction = project.pinnedAt ? "unpin" : "pin";
    pin.dataset.projectId = project.id;
    const pinLabel = project.pinnedAt
      ? label("unpinProject", "Unpin project")
      : label("pinProject", "Pin project");
    pin.setAttribute("aria-label", pinLabel + ": " + name);
    pin.innerHTML = pinSvg;
    const archive = document.createElement("button");
    archive.type = "button";
    archive.className = "registered-project-remove";
    archive.dataset.projectAction = "archive";
    archive.dataset.projectId = project.id;
    archive.setAttribute("aria-label", label("archiveProject", "Archive project") + ": " + name);
    archive.innerHTML = archiveSvg;
    const add = document.createElement("button");
    add.type = "button";
    add.className = "sidebar-new-chat";
    add.dataset.projectPath = project.path;
    add.dataset.newChat = "true";
    add.setAttribute("aria-label", label("newChat", "New chat") + ": " + name);
    add.textContent = "+";
    row.append(add, pin, archive);
    const group = document.createElement("div");
    group.className = project.pinnedAt ? "pinned-project-group" : "sidebar-project-group";
    group.dataset.orderScope = "projects";
    group.dataset.orderId = project.id;
    group.append(row);
    const list = document.createElement("div");
    list.className = "pinned-project-chats";
    for (const chat of project.recentChats || []) list.append(previewButton(project, chat));
    if (!list.childElementCount) {
      const empty = add.cloneNode(false) as HTMLButtonElement;
      empty.className = "sidebar-empty-chat";
      empty.textContent = "+ " + label("newChat", "New chat");
      list.append(empty);
    }
    bindFolder(row, project, list);
    group.append(list);
    return group;
  };

  const syncProjects = (
    projects: SidebarProject[],
    currentWorkspace: string,
    currentProjectId?: string,
    active = running,
    activityLabel = runningLabel,
  ) => {
    running = active;
    runningLabel = activityLabel;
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

    const grouped = current && !current.archivedAt && !standaloneTasks() && !chatMode
      && current.path !== chatPath;
    if (projectSection && projectHeading) {
      if (grouped) {
        projectSection.dataset.orderScope = "projects";
        projectSection.dataset.orderId = current.id;
        projectSection.removeAttribute("aria-labelledby");
      } else {
        delete projectSection.dataset.orderScope;
        delete projectSection.dataset.orderId;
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
    const pinnedProjects = lastProjects.filter(p =>
      p.pinnedAt && (others.includes(p) || (grouped && p === current))
    );
    const projectsWithPinnedChats = others.filter(
      p => !p.pinnedAt && Array.isArray(p.pinnedChats) && p.pinnedChats.length > 0,
    );
    hasOtherPinned = pinnedProjects.length > 0 || projectsWithPinnedChats.length > 0;
    const sig = JSON.stringify([
      currentPinned ? current?.id : null,
      pinnedProjects.map(p => [
        p.id,
        p.name,
        p.path,
        previewSignature(p.recentChats),
      ]),
      projectsWithPinnedChats.map(p => [
        p.id,
        p.name,
        p.path,
        previewSignature(p.pinnedChats),
      ]),
    ]);
    if (sig === otherSignature) {
      updateVisibility();
      return;
    }
    otherSignature = sig;
    const nodes: HTMLElement[] = [];
    const unpinChatLabel = label("unpinChat", "Unpin");
    for (const project of pinnedProjects)
      nodes.push(project === current && projectSection ? projectSection : projectGroup(project));

    for (const project of projectsWithPinnedChats) {
      const group = document.createElement("div");
      group.className = "pinned-project-group is-chat-only-group";
      const folder = projectRow(project);
      group.append(folder);
      const chatList = document.createElement("div");
      chatList.className = "pinned-project-chats";
      for (const chat of project.pinnedChats || []) {
        const chatRow = document.createElement("div");
        chatRow.className = "pinned-chat-row";
        const chatBtn = previewButton(project, chat);
        chatRow.dataset.orderScope = "project:" + project.id;
        chatRow.dataset.orderId = chat.id;
        delete chatBtn.dataset.orderScope;
        delete chatBtn.dataset.orderId;
        const unpinBtn = document.createElement("button");
        unpinBtn.type = "button";
        unpinBtn.className = "session-action session-pin-trigger is-pinned-action";
        unpinBtn.dataset.projectAction = "unpin-chat";
        unpinBtn.dataset.projectId = project.id;
        unpinBtn.dataset.sessionId = chat.id;
        unpinBtn.setAttribute("aria-label", unpinChatLabel + ": " + chatBtn.textContent);
        unpinBtn.innerHTML = pinSvg;
        chatRow.append(chatBtn, unpinBtn);
        chatList.append(chatRow);
      }
      bindFolder(folder, project, chatList, true);
      group.append(chatList);
      nodes.push(group);
    }

    otherHost.replaceChildren(...nodes);
    updateVisibility();
  };

  return {
    projectGroup,
    snapshotExpansion,
    rememberCurrent: (open: boolean) => remember(lastProjectId, open),
    restoreExpansion(entries: Array<[string, boolean]>, currentId?: string) {
      if (!initialized) {
        for (const [id, open] of entries) expansion.set(id, open);
        initialized = true;
      }
      if (!currentId) return true;
      if (!expansion.has(currentId) || lastProjectId !== currentId && lastProjectId !== undefined)
        expansion.set(currentId, true);
      return expansion.get(currentId) !== false;
    },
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
    previewSignature,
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
          const open = expansion.get(pinnedKey(lastProjectId || "")) ?? true;
          currentFolder.setAttribute("aria-expanded", String(open));
          currentFolder.setAttribute("aria-controls", "pinnedCurrentChats");
          currentFolder.innerHTML = '<span class="registered-project-icon project-folder-icon">'
            + (open ? folderOpenSvg : folderSvg)
            + '</span><span class="project-copy"><strong></strong></span>';
          const strong = currentFolder.querySelector("strong");
          if (strong) strong.textContent = nameText;
        }
      }
      if (currentChatsHost) {
        currentChatsHost.hidden = showFolder
          && currentFolder?.getAttribute("aria-expanded") === "false";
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
        if (!currentChatsHost) return;
        const open = Boolean(currentChatsHost.hidden);
        currentChatsHost.hidden = !open;
        currentFolder.setAttribute("aria-expanded", String(open));
        const icon = currentFolder.querySelector(".project-folder-icon");
        if (icon) icon.innerHTML = open ? folderOpenSvg : folderSvg;
        remember(pinnedKey(lastProjectId || ""), open);
      });
      body?.addEventListener("click", (event) => {
        const target = event.target as Element | null;
        if (!target || (projectSection && projectSection.contains(target))) return;
        if (currentChatsHost && currentChatsHost.contains(target)) {
          handleSessionClick(event);
          return;
        }
        const actionBtn = target.closest<HTMLElement>("[data-project-action]");
        if (actionBtn) {
          if (!deps.ready()) return;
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
