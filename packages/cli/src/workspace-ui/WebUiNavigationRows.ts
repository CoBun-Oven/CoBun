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
      if (!row || (signatures.get(row) !== signature && !row.dataset.editing)) {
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

/** Preserve the full session label for assistive technology. */
export function createSessionButton(
  session: { id: string; active?: boolean; model?: string },
  standalone: boolean,
  label: string,
  prefix: string,
  time: string,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "recent-session";
  if (standalone) button.dataset.projectSessionId = session.id;
  else button.dataset.sessionId = session.id;
  button.setAttribute("aria-label", prefix + ": " + label);
  if (session.active) button.setAttribute("aria-current", "page");
  const title = document.createElement("span");
  title.className = "recent-session-title";
  const titleLabel = document.createElement("span");
  titleLabel.className = "recent-session-title-text";
  titleLabel.textContent = label;
  title.append(titleLabel);
  button.dataset.sidebarTip = label;
  const meta = document.createElement("span");
  meta.className = "recent-session-meta";
  meta.textContent = time;
  button.setAttribute(
    "aria-description",
    [meta.textContent, session.model].filter(Boolean).join(" · "),
  );
  button.append(title, meta);
  return button;
}

/** Edit the sidebar label in place, without turning a double click into a session switch. */
export function bindSessionRename(
  sidebar: HTMLElement,
  label: string,
  available: () => boolean,
  save: (id: string, title: string, standalone: boolean) => void,
) {
  let pending: number | undefined;
  const cancelOpen = () => {
    window.clearTimeout(pending);
    pending = undefined;
  };

  function startInlineSessionRename(row: HTMLElement | null) {
    cancelOpen();
    const button = row?.querySelector<HTMLButtonElement>(".recent-session");
    const id = button?.dataset.sessionId || button?.dataset.projectSessionId;
    if (
      !row || row.dataset.background || !button || !id || row.dataset.editing || button.disabled
      || !available()
    ) return;
    const initial = button.dataset.sidebarTip || "";
    const input = document.createElement("input");
    input.className = "session-rename-input";
    input.value = initial;
    input.maxLength = 120;
    input.setAttribute("aria-label", label);
    input.autocomplete = "off";
    const style = getComputedStyle(button);
    input.style.paddingInline = style.paddingInlineStart;
    input.style.font = style.font;
    row.dataset.editing = "true";
    row.append(input);

    const finish = (commit: boolean) => {
      if (!row.dataset.editing) return;
      delete row.dataset.editing;
      input.remove();
      const title = input.value.trim();
      if (commit && title && title !== initial) save(id, title, !!button.dataset.projectSessionId);
    };
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      finish(event.key === "Enter");
      if (!button.disabled) button.focus({ preventScroll: true });
    });
    input.addEventListener("blur", () => finish(true));
    input.focus({ preventScroll: true });
    input.select();
  }

  // Only mouse clicks on an inactive title need to wait for a possible second click.
  let touch = false;
  document.addEventListener("pointerdown", event => {
    // Commit a mouse click outside the editor even when the target keeps focus
    // on mousedown. Let blur own the save, including keyboard navigation.
    const active = document.activeElement;
    if (
      event.pointerType === "mouse" && event.button === 0 && active instanceof HTMLInputElement
      && active.classList.contains("session-rename-input") && sidebar.contains(active)
      && event.target !== active
    ) active.blur();
    touch = event.pointerType === "touch";
    cancelOpen();
  }, true);
  document.addEventListener("keydown", cancelOpen, true);
  sidebar.addEventListener("click", event => {
    if (
      !event.detail || !(event.target instanceof Element)
      || !event.target.closest(".recent-session-title")
      || touch
    ) return;
    const button = event.target.closest<HTMLButtonElement>(".recent-session");
    if (
      !button || button.disabled || button.closest(".is-archived, [data-background]")
      || !available()
    ) return;
    cancelOpen();
    if (event.detail === 1 && button.hasAttribute("aria-current")) return;
    event.stopPropagation();
    if (event.detail === 1) {
      pending = window.setTimeout(() => {
        if (button.isConnected && available()) button.click();
      }, 275);
    }
  }, true);
  sidebar.addEventListener("dblclick", event => {
    if (
      touch || !(event.target instanceof Element) || !event.target.closest(".recent-session-title")
    )
      return;
    event.preventDefault();
    startInlineSessionRename(event.target.closest(".session-row:not(.is-archived)"));
  });
  return startInlineSessionRename;
}
