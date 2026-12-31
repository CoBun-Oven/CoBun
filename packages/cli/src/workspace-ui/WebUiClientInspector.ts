type InspectorTab = "tasks" | "activity" | "changes" | "settings";

interface InspectorElements {
  inspector: HTMLElement;
  inspectorBackdrop: HTMLElement;
  inspectorButton: HTMLButtonElement;
  inspectorClose: HTMLButtonElement;
  inspectorContent: HTMLElement;
  runContent: HTMLElement;
  appShell: HTMLElement;
  menuButton: HTMLButtonElement;
  tasksTab: HTMLButtonElement;
  activityTab: HTMLButtonElement;
  tasksPanel: HTMLElement;
  activityPanel: HTMLElement;
  changesPanel: HTMLElement;
  settingsPanel: HTMLElement;
}

interface InspectorState {
  activeInspectorTab: InspectorTab;
  inspectorScrollPositions: Record<InspectorTab, number>;
  inspectorReturnFocus: HTMLElement | null;
}

interface InspectorRuntime {
  elements: InspectorElements;
  state: InspectorState;
  syncSidebarInteractivity: () => void;
  syncScrollAffordance: (element: HTMLElement) => void;
  setWorkbench: (tab: "run" | "changes" | null, moveFocus?: boolean) => void;
}

/** Typed inspector lifecycle, focus containment, and tab controller. */
function createInspectorController(runtime: InspectorRuntime) {
  const {
    elements,
    state,
    syncSidebarInteractivity,
    syncScrollAffordance,
    setWorkbench,
  } = runtime;
  const tabNames: InspectorTab[] = ["tasks", "activity"];
  const sectionButtons = Array.from(
    elements.settingsPanel.querySelectorAll<HTMLButtonElement>(
      "[data-settings-target]",
    ),
  );

  const settingsTitle = elements.settingsPanel.querySelector<HTMLElement>("#settingsTitle")!;
  const rail = sectionButtons[0]?.parentElement ?? null;
  const sectionScrollPositions = new Map<string, number>();
  let activeSection = "settingsGeneral";

  function syncRailIndicator(instant = false): void {
    if (!rail || !rail.style || !rail.classList) return;
    const active = sectionButtons.find((button) => button.dataset.settingsTarget === activeSection);
    if (!active || active.hidden || typeof active.offsetHeight !== "number" || !active.offsetHeight)
      return;
    if (instant) rail.classList.add("is-indicator-snap");
    rail.style.setProperty("--rail-indicator-y", active.offsetTop + "px");
    rail.style.setProperty("--rail-indicator-h", active.offsetHeight + "px");
    rail.classList.add("has-rail-indicator");
    if (instant && typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => rail.classList.remove("is-indicator-snap"));
    } else if (instant) {
      rail.classList.remove("is-indicator-snap");
    }
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", () => {
      if (elements.inspector?.classList?.contains("is-open")) syncRailIndicator(true);
    });
  }

  function navigateSettingsSection(id: string, focusContent = true): void {
    const selected = sectionButtons.find((button) => button.dataset.settingsTarget === id);
    const target = document.getElementById(id);
    if (!selected || selected.hidden || !target || !elements.settingsPanel.contains(target)) return;

    if (activeSection !== id) {
      sectionScrollPositions.set(activeSection, elements.inspectorContent.scrollTop);
      activeSection = id;
      for (const button of sectionButtons) {
        const isActive = button === selected;
        button.setAttribute("aria-selected", String(isActive));
        button.tabIndex = isActive ? 0 : -1;
        const panel = document.getElementById(button.dataset.settingsTarget ?? "");
        if (panel) panel.hidden = !isActive;
      }
      settingsTitle.textContent = (typeof selected.querySelector === "function"
        ? selected.querySelector("span")?.textContent?.trim()
        : undefined)
        || selected.textContent?.trim()
        || "";
      elements.inspectorContent.scrollTop = sectionScrollPositions.get(id) ?? 0;
      document.dispatchEvent(new Event("cobun:surface-change"));
      syncScrollAffordance(elements.inspectorContent);
      syncRailIndicator(false);
    }
    if (focusContent) target.focus({ preventScroll: true });
    else selected.focus({ preventScroll: true });
  }

  function handleSettingsTabKeydown(event: KeyboardEvent): void {
    const visible = sectionButtons.filter((button) => button.getClientRects().length > 0);
    const current = visible.indexOf(event.target as HTMLButtonElement);
    if (current < 0) return;
    let index: number;
    if (event.key === "Home") index = 0;
    else if (event.key === "End") index = visible.length - 1;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
      index = (current + visible.length - 1) % visible.length;
    else if (event.key === "ArrowRight" || event.key === "ArrowDown")
      index = (current + 1) % visible.length;
    else return;
    event.preventDefault();
    const next = visible[index];
    navigateSettingsSection(next.dataset.settingsTarget ?? "", false);
    next.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function setInspector(open: boolean, tab?: InspectorTab): void {
    if (open && tab && tab !== "settings") {
      if (elements.inspector.classList.contains("is-open")) setInspector(false);
      selectInspectorTab(tab);
      if (tab === "tasks") elements.tasksTab.focus();
      else if (tab === "activity") elements.activityTab.focus();
      return;
    }
    const wasOpen = elements.inspector.classList.contains("is-open");
    if (!open && !wasOpen) {
      setWorkbench(null);
      return;
    }
    if (open && !wasOpen) {
      state.inspectorReturnFocus = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    }
    document.dispatchEvent(new Event("cobun:surface-change"));
    if (open) {
      elements.appShell.classList.remove("sidebar-open");
      elements.menuButton.setAttribute("aria-expanded", "false");
    }
    elements.inspector.classList.toggle("is-open", open);
    elements.inspectorBackdrop.classList.toggle("is-open", open);
    elements.inspectorBackdrop.hidden = !open;
    elements.inspector.setAttribute("aria-hidden", open ? "false" : "true");
    elements.inspector.inert = !open;
    elements.inspectorButton.setAttribute(
      "aria-expanded",
      open ? "true" : "false",
    );
    syncSidebarInteractivity();
    if (open && !wasOpen) {
      syncRailIndicator(true);
      elements.inspectorClose.focus();
    } else if (!open && wasOpen) {
      const returnTarget = state.inspectorReturnFocus?.isConnected
        ? state.inspectorReturnFocus
        : elements.inspectorButton;
      state.inspectorReturnFocus = null;
      (returnTarget.closest("[inert], [hidden]")
        ? elements.menuButton
        : returnTarget).focus();
    }
  }

  function trapInspectorFocus(event: KeyboardEvent): void {
    if (
      event.key !== "Tab"
      || !elements.inspector.classList.contains("is-open")
    ) {
      return;
    }
    const focusable = Array.from(
      elements.inspector.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter(
      (node) =>
        node.tabIndex >= 0
        && !node.hidden
        && node.getClientRects().length > 0
        && getComputedStyle(node).visibility !== "hidden",
    );
    if (!focusable.length) {
      event.preventDefault();
      elements.inspector.focus();
      return;
    }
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

  function selectInspectorTab(tab: InspectorTab): void {
    if (tab === "settings") {
      setInspector(true, "settings");
      return;
    }
    if (tab === "changes") {
      setWorkbench("changes");
      return;
    }
    // Reveal the scroll container before reading or restoring its position.
    setWorkbench("run", false);
    const changed = tab !== state.activeInspectorTab;
    if (changed) {
      state.inspectorScrollPositions[state.activeInspectorTab] = elements.runContent.scrollTop;
      state.activeInspectorTab = tab;
    }
    const active = {
      tasks: tab === "tasks",
      activity: tab === "activity",
    };
    const tabs: Array<readonly [HTMLButtonElement, boolean]> = [
      [elements.tasksTab, active.tasks],
      [elements.activityTab, active.activity],
    ];
    for (const [button, selected] of tabs) {
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.tabIndex = selected ? 0 : -1;
    }
    elements.tasksPanel.hidden = !active.tasks;
    elements.activityPanel.hidden = !active.activity;
    if (changed)
      elements.runContent.scrollTop = state.inspectorScrollPositions[tab] || 0;
    syncScrollAffordance(elements.runContent);
  }

  function handleInspectorTabKeydown(event: KeyboardEvent): void {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const tabs = [elements.tasksTab, elements.activityTab];
    const currentTarget = event.currentTarget instanceof HTMLButtonElement
      ? event.currentTarget
      : tabs[0];
    const current = Math.max(0, tabs.indexOf(currentTarget));
    let next: number;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else {
      next = (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length)
        % tabs.length;
    }
    selectInspectorTab(tabNames[next]);
    tabs[next].focus();
  }

  return {
    setInspector,
    trapInspectorFocus,
    selectInspectorTab,
    handleInspectorTabKeydown,
    navigateSettingsSection,
    handleSettingsTabKeydown,
  };
}

export const WEB_UI_CLIENT_INSPECTOR_SCRIPT =
  `  const { setInspector, trapInspectorFocus, selectInspectorTab, handleInspectorTabKeydown, navigateSettingsSection, handleSettingsTabKeydown } = `
  + `(${createInspectorController.toString()})({ elements, state, syncSidebarInteractivity, syncScrollAffordance, setWorkbench });\n\n`;
