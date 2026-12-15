/** Keep a single hover preview active across the sidebar, workspace and usage meter. */
export function bindHoverCards() {
  let current: (() => void) | undefined;
  let timer: number | undefined;
  const dismiss = () => {
    window.clearTimeout(timer);
    const close = current;
    current = undefined;
    close?.();
  };
  function createHover(close: () => void) {
    return {
      enter() {
        if (current !== close) dismiss();
        window.clearTimeout(timer);
        current = close;
      },
      leave() {
        if (current !== close) return;
        window.clearTimeout(timer);
        // Bridge the small gap between a trigger and its detached card.
        timer = window.setTimeout(dismiss, 150);
      },
      clear() {
        if (current !== close) return;
        window.clearTimeout(timer);
        current = undefined;
      },
    };
  }
  window.addEventListener("blur", dismiss);
  window.addEventListener("cobun:workspace-mode-changed", dismiss);

  /** Preview the folder or usage card without moving focus away from the composer. */
  function bindWorkspaceLocation(location: HTMLDetailsElement): void {
    const summary = location.querySelector("summary");
    let preview = false;
    const hover = createHover(() => close());
    const close = () => {
      hover.clear();
      preview = false;
      location.open = false;
    };
    location.addEventListener("pointerenter", event => {
      if (event.pointerType !== "mouse" || event.buttons) return;
      hover.enter();
      if (!location.open) {
        preview = true;
        location.open = true;
      }
    });
    location.addEventListener("pointerleave", event => {
      if (event.pointerType !== "mouse") return;
      hover.leave();
    });
    summary?.addEventListener("click", event => {
      if (preview && location.open) event.preventDefault();
      preview = false;
    });
    const closeOutside = (event: Event) => {
      if (location.open && event.target instanceof Node && !location.contains(event.target)) {
        close();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || !location.open)
        return;
      event.preventDefault();
      const restore = location.contains(document.activeElement);
      close();
      if (restore) summary?.focus();
    });
  }

  /** Share placement and dismissal for project paths and pinned chat details. */
  function bindSidebarProjectPaths(sidebar: HTMLElement): void {
    const card = document.createElement("div");
    card.className = "sidebar-project-path";
    card.dir = "auto";
    card.setAttribute("role", "tooltip");
    let active: HTMLElement | null = null;
    const hover = createHover(() => hide());
    const hide = () => {
      hover.clear();
      active = null;
      card.remove();
    };
    function show(target: EventTarget | null) {
      if (!(target instanceof Element)) return;
      const button = target.closest<HTMLElement>(
        "#projectToggle, .registered-project-open, [data-pin-source]",
      );
      const path = button?.dataset.sidebarTip;
      if (!button || !path) return;
      hover.enter();
      if (active === button) return;
      active = button;
      card.textContent = path;
      const source = button.dataset.pinSource;
      card.classList.toggle("sidebar-pin-info", Boolean(source));
      if (source) {
        const details = document.createElement("div");
        const project = document.createElement("span");
        project.textContent = source;
        const time = document.createElement("span");
        time.textContent = button.dataset.pinTime || "";
        details.append(project, time);
        card.append(details);
      }
      const row = button.getBoundingClientRect();
      const left = sidebar.getBoundingClientRect().right + 8;
      const beside = window.innerWidth - left >= 220;
      const x = beside ? left : Math.max(8, row.left);
      card.style.pointerEvents = source && !beside ? "none" : "";
      card.style.left = x + "px";
      card.style.maxWidth = Math.min(360, window.innerWidth - x - 8) + "px";
      document.body.append(card);
      const height = card.offsetHeight;
      const y = beside
        ? row.top + (row.height - height) / 2
        : row.bottom + height + 16 <= window.innerHeight
        ? row.bottom + 8
        : row.top - height - 8;
      card.style.top = Math.max(8, Math.min(y, window.innerHeight - height - 8)) + "px";
    }
    sidebar.addEventListener("pointerover", event => {
      if (event.pointerType === "mouse" && !event.buttons) show(event.target);
    });
    sidebar.addEventListener("focusin", event => {
      if (
        document.documentElement.dataset.inputMode === "keyboard" && event.target instanceof Element
        && event.target.matches("[data-pin-source]:focus-visible")
      ) show(event.target);
    });
    sidebar.addEventListener("focusout", event => {
      if (event.target === active) hide();
    });
    sidebar.addEventListener("pointerout", event => {
      if (!active || !(event.target instanceof Node) || !active.contains(event.target)) return;
      if (event.relatedTarget instanceof Node && active.contains(event.relatedTarget)) return;
      hover.leave();
    });
    card.addEventListener("pointerenter", hover.enter);
    card.addEventListener("pointerleave", hover.leave);
    document.addEventListener("pointerdown", event => {
      if (active && event.target instanceof Node && !card.contains(event.target)) hide();
    }, true);
    document.addEventListener("keydown", event => {
      if (active && event.key === "Escape") hide();
    });
    sidebar.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
  }

  for (const id of ["workspaceLocation", "runtimeStatus"]) {
    const element = document.getElementById(id);
    if (element instanceof HTMLDetailsElement) bindWorkspaceLocation(element);
  }
  const sidebar = document.getElementById("sidebar");
  if (sidebar) bindSidebarProjectPaths(sidebar);
  return createHover;
}
