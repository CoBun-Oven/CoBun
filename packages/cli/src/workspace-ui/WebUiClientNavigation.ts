import { mergeSidebarOrder } from "../workspace-protocol/SidebarOrder.js";
import { createSidebarOrder } from "./SidebarOrder.js";
import { createSessionButton } from "./WebUiNavigationRows.js";

/** Sidebar projection shared by initial status, background updates and local searches. */
export const WEB_UI_CLIENT_NAVIGATION_SCRIPT = String
  .raw`  const createSessionButton = ${createSessionButton.toString()};
  let navigationDeferred = false;
  const sidebarOrder = (${createSidebarOrder.toString()})(
    sidebarOrder => api('changeProject', { json: {action:'layout', sidebarOrder} }),
    () => showToast(stageCopy('Could not save the sidebar order.', '侧栏顺序保存失败。', '側欄順序儲存失敗。'), 'warning'),
    ${mergeSidebarOrder.toString()}
  );
  function renderSessionNavigation(sessionData) {
    if (sidebarDrag.dragging()) {
      navigationDeferred = true;
      return;
    }
    state.sessionData = sessionData || {};
    const scope = state.status?.sidebarScope;
    const sessions = sidebarOrder.arrange(scope, Array.isArray(sessionData?.recent) ? sessionData.recent : []);
    const archivedSessions = Array.isArray(sessionData && sessionData.archived)
      ? sessionData.archived
      : [];
    const active = sessions.find((session) => session.active);
    const activeTitle = state.status?.projectArchivedAt ? byId('archivedWorkspace').querySelector('h2').textContent : active && active.title || copy.untitledTask;
    byId('workspaceName').textContent = sessionData?.draft && !state.status?.projectArchivedAt ? '' : activeTitle;
    const query = state.sessionQuery.trim().toLocaleLowerCase();
    const matchingSessions = query
      ? sessions.filter((session) => [session.title, session.model]
          .filter(Boolean)
          .some((value) => String(value).toLocaleLowerCase().includes(query)))
      : sessions;
    const running = session => state.status?.backgroundSessions?.includes(session.id);
    const sessionMeta = session => running(session) ? copy.running : relativeSessionTime(session.updatedAt);
    const sessionSignature = session => [scope, state.status?.projectArchivedAt, session.title, session.model, Boolean(session.active), Boolean(session.pinned), sessionMeta(session)];
    const sessionRow = (session, standalone) => {
      const isActive = Boolean(session.active);
      const isPinned = Boolean(session.pinned);
      const row = document.createElement('div');
      row.className = 'session-row'
        + (isPinned ? ' is-pinned' : '')
        + (isActive ? ' is-active' : '');
      row.dataset.orderScope = standalone ? 'standalone' : scope;
      row.dataset.orderId = session.id;
      const button = createSessionButton(session, standalone, session.title || copy.untitledTask,
        copy.recentSession, sessionMeta(session));
      row.append(button);
      if (running(session)) row.dataset.background = 'true';
      if (running(session) || (standalone && !isPinned)) return row;
      const actions = document.createElement('span');
      actions.className = 'session-actions';
      if (standalone) {
        pinnedSidebar.attachChatPin(actions, session, copy, state.status.standaloneChats.id);
        row.append(actions);
        return row;
      }
      const menuTrigger = document.createElement('button');
      menuTrigger.type = 'button';
      menuTrigger.className = 'session-action session-menu-trigger';
      menuTrigger.dataset.sessionMenu = 'active';
      menuTrigger.dataset.sessionId = session.id;
      menuTrigger.dataset.sessionActive = isActive ? 'true' : 'false';
      menuTrigger.dataset.sessionPinned = isPinned ? 'true' : 'false';
      menuTrigger.setAttribute('aria-haspopup', 'menu');
      menuTrigger.setAttribute('aria-expanded', 'false');
      const moreLabel = language === 'en' ? 'More actions' : '更多操作';
      menuTrigger.setAttribute('aria-label', moreLabel);
      menuTrigger.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="6" cy="12" r="1.35"/><circle cx="12" cy="12" r="1.35"/><circle cx="18" cy="12" r="1.35"/></svg>';
      actions.append(menuTrigger);
      if (!state.status?.projectArchivedAt) pinnedSidebar.attachChatPin(actions, session, copy);
      row.append(actions);
      return row;
    };
    const renderList = (container, items, standalone = false) => reconcileNavigation(
      container, items, session => session.id, sessionSignature, session => sessionRow(session, standalone)
    );
    const hoistPinned = !state.status?.projectArchivedAt;
    const pinnedVisible = hoistPinned ? matchingSessions.filter((session) => session.pinned) : [];
    const regular = hoistPinned ? matchingSessions.filter(session => !session.pinned) : matchingSessions;
    if (!query && active) state.sessionLimit = Math.max(state.sessionLimit, regular.indexOf(active) + 1);
    const regularVisible = regular.slice(0, state.sessionLimit);
    renderList(elements.recentSessions, regularVisible, false);
    const allStandalone = sidebarOrder.arrange('standalone', state.status?.standaloneChats?.recent || []);
    const standalone = allStandalone.filter(session => !session.pinned);
    const pinnedStandalone = allStandalone.filter(session => session.pinned);
    const pins = pinnedSidebar.items();
    const standaloneName = stageCopy('Standalone chats', '独立对话', '獨立對話');
    const appendPin = (session, standalone) => {
      const owner = standalone ? 'standalone' : scope;
      const source = owner === 'chat' ? 'Chat' : owner === 'standalone' ? standaloneName : workspaceName(state.status.workspace);
      pins.push({
        id: pinnedSidebar.pinKey(owner, session.id),
        signature: ['session', source, standalone, ...sessionSignature(session)],
        render: () => {
          const row = sessionRow(session, standalone);
          const button = row.querySelector('.recent-session');
          button.dataset.pinSource = source;
          button.dataset.pinUpdated = session.updatedAt || '';
          return row;
        },
      });
    };
    for (const session of pinnedVisible) appendPin(session, false);
    for (const session of pinnedStandalone) appendPin(session, true);
    const pinList = byId('pinnedSectionBody');
    reconcileNavigation(pinList, sidebarOrder.arrange(pinnedSidebar.pinScope(), pins), item => item.id, item => item.signature, item => {
      const row = item.render();
      row.dataset.pinKey = item.id;
      return row;
    });
    for (const button of pinList.querySelectorAll('[data-pin-updated]')) {
      button.dataset.pinTime = button.dataset.pinUpdated ? relativeSessionTime(button.dataset.pinUpdated) : '';
    }
    pinnedSidebar.syncVisibility(pins.length);
    byId('standaloneSection').hidden = !standalone.length;
    renderList(elements.standaloneSessions, standalone.slice(0, state.standaloneLimit), true);
    byId('standaloneShowMore').hidden = standalone.length <= state.standaloneLimit;
    renderArchivedChats(archivedSessions, {
      projectTitle: document.body?.dataset?.chatOnly !== 'true' && state.status?.workspace && !isDefaultTask(state.status.workspace)
        ? workspaceName(state.status.workspace)
        : '',
      untitledTask: copy.untitledTask,
      fallbackRestore: copy.restoreSession || 'Restore',
      formatTime: relativeSessionTime,
    });
    elements.sessionSearchField.hidden = sessions.length < 12 && !query;
    elements.sessionShowMore.hidden = regularVisible.length >= regular.length;
    elements.recentEmpty.textContent = query ? copy.noMatchingChats :
      pinnedVisible.length ? byId('pinnedSection').dataset.allPinned : copy.noRecentTasks;
    const emptyProject = scope?.startsWith('project:') === true && !state.status?.projectArchivedAt &&
      !query && sessions.length === 0;
    elements.projectChatBody.classList.toggle('is-empty-project', emptyProject);
    elements.recentEmpty.hidden = emptyProject || regularVisible.length > 0;
    syncScrollAffordance(elements.projectChatBody);
  }

  function renderProjectNavigation(projects, currentWorkspace) {
    if (sidebarDrag.dragging()) {
      navigationDeferred = true;
      return;
    }
    const current = projectPathKey(currentWorkspace || '');
    projects = sidebarOrder.arrange('projects', projects).map(project => ({
      ...project,
      recentChats: sidebarOrder.arrange('project:' + project.id, project.recentChats || [], false),
      pinnedChats: sidebarOrder.arrange('project:' + project.id, project.pinnedChats || [], false),
    }));
    const section = byId('projectSection');
    pinnedSidebar.syncProjects(projects, currentWorkspace, state.status?.workspaceProjectId, state.status?.backgroundSessions || [], copy.running);
    const activeId = section.dataset.orderId;
    const chatPath = decodeURIComponent(document.body.dataset.chatPath || '');
    const recentProjects = projects.filter(item => {
      if (item.pinnedAt) return false;
      if (item.id === activeId) return true;
      return item.available === true && !item.archivedAt && item.id !== state.status?.workspaceProjectId &&
        projectPathKey(item.path || '') !== current && item.path !== chatPath;
    });
    const hints = projectFolderHints([
      ...(currentWorkspace && !isDefaultTask(currentWorkspace)
        ? [{ name: workspaceName(currentWorkspace), path: currentWorkspace }] : []),
      ...recentProjects.filter(p => p.id !== activeId).map(p => ({name: p.name || workspaceName(p.path), path: p.path})),
    ]);
    reconcileNavigation(elements.projectList, recentProjects, project => project.id === activeId ? '@active' : project.id || project.path,
      project => project.id === activeId ? ['@active'] : [project.name, project.path, hints.get(project.path), Boolean(project.pinnedChats?.length), pinnedSidebar.previewSignature(project.recentChats)],
      project => project.id === activeId ? section : pinnedSidebar.projectGroup(project, hints.get(project.path)));
    elements.recentProjectsShell.hidden = elements.projectList.childElementCount === 0;
    syncScrollAffordance(elements.projectList);
    window.dispatchEvent(new Event('cobun:projects-updated'));
  }`;
