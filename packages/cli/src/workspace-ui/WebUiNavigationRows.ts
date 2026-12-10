/** Show the shortest distinguishing folder suffix only for projects sharing a display name. */
export function projectFolderHints(
  projects: ReadonlyArray<{ name: string; path: string }>,
): Map<string, string> {
  const hints = new Map<string, string>();
  const parents = projects.map(({ path }) => {
    const windows = /^(?:[A-Za-z]:|\\\\)/.test(path);
    const separator = windows && path.includes("\\") ? "\\" : "/";
    const parts = (windows ? path.replace(/\\/g, "/") : path).split("/").filter(Boolean);
    return { parts: parts.slice(0, -1), separator };
  });
  for (const [index, project] of projects.entries()) {
    const others = parents.filter((_, i) => i !== index && projects[i].name === project.name);
    if (!others.length) continue;
    const { parts, separator } = parents[index];
    let count = 1;
    while (
      count < parts.length
      && others.some(parent =>
        parent.parts.slice(-count).join("/") === parts.slice(-count).join("/")
      )
    ) count++;
    hints.set(project.path, parts.slice(-count).join(separator) || separator);
  }
  return hints;
}

/** Retain unchanged navigation controls while a live session moves, updates, or disappears. */
export function createNavigationRows() {
  const signatures = new WeakMap<HTMLElement, string>();
  return function reconcile<T>(
    container: HTMLElement,
    items: T[],
    id: (item: T) => string,
    content: (item: T) => unknown[],
    render: (item: T) => HTMLElement,
  ): void {
    const old = Array.from(container.children) as HTMLElement[];
    const byId = new Map(old.map(row => [row.dataset.navigationId, row]));
    const focused = container.contains(document.activeElement)
      ? document.activeElement as HTMLElement
      : null;
    const focusedRow = focused?.closest<HTMLElement>("[data-navigation-id]");
    const action = focused?.dataset.sessionAction
      || focused?.dataset.projectAction
      || (focused?.dataset.sessionMenu ? "menu" : undefined);

    for (const [index, item] of items.entries()) {
      const key = id(item);
      const signature = JSON.stringify(content(item));
      let row = byId.get(key);
      if (!row || signatures.get(row) !== signature) {
        const updated = render(item);
        updated.dataset.navigationId = key;
        signatures.set(updated, signature);
        row?.replaceWith(updated);
        row = updated;
      }
      if (container.children[index] !== row)
        container.insertBefore(row, container.children[index] ?? null);
      byId.delete(key);
    }
    for (const row of byId.values()) row.remove();

    if (!focusedRow || !focused || document.activeElement === focused) return;
    const rows = Array.from(container.children) as HTMLElement[];
    const target = rows.find(row => row.dataset.navigationId === focusedRow.dataset.navigationId)
      ?? rows[Math.min(old.indexOf(focusedRow), rows.length - 1)];
    const buttons = target?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
    const equivalent = Array.from(buttons ?? []).find(button =>
      (button.dataset.sessionAction
        || button.dataset.projectAction
        || (button.dataset.sessionMenu ? "menu" : undefined)) === action
    );
    (equivalent ?? buttons?.[0])?.focus({ preventScroll: true });
  };
}

/** Dismiss the current folder disclosure when focus leaves it or Escape is pressed, and reveal on hover. */
export function bindWorkspaceLocation(location: HTMLDetailsElement): void {
  let openedByHover = false;
  const summary = location.querySelector("summary");
  location.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "touch") return;
    if (!location.open) {
      openedByHover = true;
      location.open = true;
    }
  });
  location.addEventListener("pointerleave", () => {
    openedByHover = false;
    location.open = false;
  });
  summary?.addEventListener("click", (event) => {
    if (openedByHover && location.open) {
      event.preventDefault();
      openedByHover = false;
    }
  });
  const closeOutside = (event: Event) => {
    if (location.open && event.target instanceof Node && !location.contains(event.target)) {
      openedByHover = false;
      location.open = false;
    }
  };
  document.addEventListener("pointerdown", closeOutside);
  document.addEventListener("focusin", closeOutside);
  location.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || !location.open)
      return;
    openedByHover = false;
    event.preventDefault();
    location.open = false;
    summary?.focus();
  });
}

/** Show a crisp right-side frosted tooltip for sidebar project paths and truncated session names. */
export function bindSidebarTooltips(sidebar: HTMLElement | null): void {
  if (!sidebar) return;
  const tip = document.createElement("div");
  tip.className = "sidebar-row-tooltip";
  tip.id = "sidebarRowTooltip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.append(tip);

  let activeTarget: HTMLElement | null = null;
  const hide = () => {
    activeTarget = null;
    tip.hidden = true;
  };

  sidebar.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-sidebar-tip]")
      : null;
    if (!target) {
      hide();
      return;
    }
    const text = (target.dataset.sidebarTip || "").trim();
    if (!text) {
      hide();
      return;
    }
    if (target.classList.contains("pinned-chat-preview")) {
      if (target.scrollWidth <= target.clientWidth + 1) {
        hide();
        return;
      }
    }
    if (target.classList.contains("recent-session")) {
      const titleEl = target.querySelector<HTMLElement>(".recent-session-title-text");
      if (
        !titleEl
        || (titleEl.scrollHeight <= titleEl.clientHeight + 1
          && titleEl.scrollWidth <= titleEl.clientWidth + 1)
      ) {
        hide();
        return;
      }
    }
    activeTarget = target;
    const sidebarRect = sidebar.getBoundingClientRect();
    const rowRect = target.getBoundingClientRect();
    tip.textContent = text;
    tip.style.left = Math.round(sidebarRect.right + 8) + "px";
    tip.style.top = Math.round(rowRect.top + rowRect.height / 2) + "px";
    tip.hidden = false;
  });

  sidebar.addEventListener("pointerout", (event) => {
    const related = event.relatedTarget instanceof Element
      ? event.relatedTarget.closest<HTMLElement>("[data-sidebar-tip]")
      : null;
    if (related !== activeTarget) hide();
  });

  sidebar.addEventListener("pointerleave", hide);
  sidebar.addEventListener("pointerdown", hide, true);
  sidebar.addEventListener("scroll", hide, true);
}
