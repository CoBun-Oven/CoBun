import { bindWorkspaceDivider } from "./WebUiDivider.js";
import { createPreviewGeometry } from "./browser-preview/PreviewLayout.js";

type WorkbenchTab =
  | "files"
  | "context"
  | "artifacts"
  | "terminal"
  | "browser"
  | "changes"
  | "run"
  | "verification";

interface WorkbenchRuntime {
  bindWorkspaceDivider: typeof bindWorkspaceDivider;
  geometry: ReturnType<typeof createPreviewGeometry>;
  readWidth: () => number;
  saveWidth: (width: number) => void;
  syncSidebarInteractivity: () => void;
  closeSidebar: () => void;
}

/** Owns the nonmodal workspace. Switching surfaces never destroys their DOM or session. */
export function createWorkbenchController(runtime: WorkbenchRuntime) {
  const get = (id: string) => document.getElementById(id)!;
  const workbench = get("workbench");
  const workspace = workbench.parentElement!;
  const shell = get("appShell");
  const conversation = get("conversation");
  const focus = get("browserPreviewFocus") as HTMLButtonElement;
  let expand: HTMLButtonElement | undefined;
  let close: HTMLButtonElement | undefined;
  const focusLabel = get("browserPreviewFocusLabel");
  const hide = get("browserPreviewHide");
  const divider = get("browserPreviewDivider");
  const sidebarDivider = get("sidebarResizer");
  const sidebarMax = Number(sidebarDivider.getAttribute("aria-valuemax"));
  const tabs: WorkbenchTab[] = [
    "files",
    "run",
    "changes",
    "terminal",
    "context",
    "artifacts",
    "browser",
  ];
  const panels = tabs.map(tab => get(tab === "browser" ? "browserPreviewPanel" : tab + "Panel"));
  const buttons = tabs.map(tab => get(tab + "Tab"));
  const launchers = [
    null,
    get("tasksButton"),
    null,
    null,
    get("openContextDesk"),
    null,
    get("browserPreviewButton"),
  ];
  let active: WorkbenchTab = "run";
  let preferred = runtime.readWidth();
  // Keep inline tabs under the pointer between clicks, including switches to the browser.
  let openedOnBrowser = false;
  let focused = false;
  let railInset = 0;
  let workbenchEndGap = 0;
  let railOrder: number[] = [];
  let returnFocus: HTMLElement | null = null;
  let layout = runtime.geometry.dock(workspace.clientWidth, preferred);

  function minimumWorkbenchWidth(): number {
    if (document.body?.dataset?.desktop === "true") {
      return 360;
    }
    if (active === "browser") return 740;
    // Seven touch tabs and the two split-view actions share one header.
    return window.matchMedia?.("(pointer: coarse)").matches ? 364 : 320;
  }

  function split(width: number, percent: number) {
    const task = document.body?.dataset?.desktop === "true" && active !== "browser";
    return runtime.geometry.dock(
      width,
      percent,
      minimumWorkbenchWidth() + workbenchEndGap,
      task ? 480 : 420,
    );
  }

  // Stop at the last width that fits all three panes. The split rounds to whole
  // percentages, so adding up the nominal pane minima would allow a collapse.
  function sidebarLimit(current: number): number {
    const fits = (width: number) => !split(window.innerWidth - railInset - width, preferred).narrow;
    if (workbench.hidden || !Number.isFinite(current) || fits(sidebarMax)) return sidebarMax;
    let low = current;
    let high = sidebarMax;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (fits(mid)) low = mid;
      else high = mid;
    }
    return low;
  }

  function resize(): void {
    const shellStyle = getComputedStyle(shell);
    const sidebarWidth = parseFloat(shellStyle.getPropertyValue("--sidebar-width"));
    // Count the floating panel margin even when measuring whether to exit focus mode.
    workbenchEndGap = parseFloat(shellStyle.getPropertyValue("--workbench-end-gap")) || 0;
    const widthWithSidebar = window.innerWidth - sidebarWidth - railInset;
    const autoCollapse = !workbench.hidden && window.innerWidth > 900
      && split(widthWithSidebar, preferred).narrow;
    shell.classList.toggle("sidebar-workbench-collapsed", autoCollapse);
    const limit = autoCollapse ? sidebarMax : sidebarLimit(sidebarWidth);
    if (sidebarDivider.getAttribute("aria-valuemax") !== String(limit)) {
      sidebarDivider.setAttribute("aria-valuemax", String(limit));
    }
    runtime.syncSidebarInteractivity();
    const isDesktop = document.body?.dataset?.desktop === "true";
    layout = split(
      workspace.clientWidth,
      Number.isFinite(preferred)
        ? preferred
        : isDesktop && !openedOnBrowser && workspace.clientWidth > 0
        ? Math.min(42, (414 / workspace.clientWidth) * 100)
        : isDesktop
        ? 42
        : active === "browser"
        ? 54
        : workspace.clientWidth > 0
        ? (344 / workspace.clientWidth) * 100
        : 42,
    );
    const solo = !workbench.hidden && (focused || layout.narrow);
    workspace.style.setProperty("--preview-width", layout.percent + "%");
    workspace.classList.toggle("is-preview-focus", solo);
    if (solo && conversation.contains(document.activeElement)) {
      if (rail && workbench.classList.contains("has-desk-rail")) {
        const panel = panels[tabs.indexOf(active)];
        panel.tabIndex = -1;
        panel.focus({ preventScroll: true });
      } else buttons[tabs.indexOf(active)].focus();
    }
    conversation.inert = solo;
    hide.setAttribute(
      "aria-label",
      solo
        ? hide.dataset.returnLabel || "Back to chat"
        : hide.dataset.hideLabel || "Hide workspace",
    );
    hide.setAttribute(
      "aria-description",
      solo
        ? hide.dataset.returnTitle || "Back to chat · keep tabs open"
        : hide.dataset.hideTitle || "Hide · keep tabs open",
    );
    focus.setAttribute("aria-pressed", String(solo));
    focusLabel.textContent = solo
      ? focus.dataset.splitLabel || "Split view"
      : focus.dataset.focusLabel || "Expand";
    focus.hidden = layout.narrow;
    focus.disabled = layout.narrow;
    if (expand) {
      expand.hidden = layout.narrow;
      expand.title = focusLabel.textContent;
      expand.setAttribute("aria-label", expand.title);
      expand.setAttribute("aria-pressed", String(solo));
    }
    if (close) {
      close.hidden = !layout.narrow;
      close.title = hide.getAttribute("aria-label") || "Back to chat";
      close.setAttribute("aria-label", close.title);
    }
    divider.hidden = solo;
    divider.setAttribute("aria-valuemin", String(layout.min));
    divider.setAttribute("aria-valuemax", String(layout.max));
    divider.setAttribute("aria-valuenow", String(Math.round(layout.percent)));
  }

  const motionQuery = "(prefers-reduced-motion: no-preference)";
  const entrances = new Set<Animation>();
  function cancelEntrances() {
    for (const animation of entrances) animation.cancel();
    entrances.clear();
  }
  window.matchMedia?.(motionQuery)?.addEventListener?.("change", cancelEntrances);

  // Keep header hit targets, xterm and the native browser viewport stationary.
  function revealPanel(tab: WorkbenchTab, previous: WorkbenchTab | null) {
    if (!window.matchMedia?.(motionQuery).matches) return;
    const index = tabs.indexOf(tab);
    const panel = panels[index];
    const order = workbench.classList.contains("has-desk-rail")
      ? [...new Set([...railOrder, ...tabs.keys()])]
      : [...tabs.keys()];
    const direction = previous
      ? Math.sign(order.indexOf(index) - order.indexOf(tabs.indexOf(previous)))
      : 0;
    const start = direction ? "translateY(" + direction * 5 + "px)" : "translateY(4px)";
    const body = panel.querySelectorAll<HTMLElement>(
      ":scope > :is(.desk-shelf,.desk-tree,.desk-capacity-summary,.output-board,#runContent,#shellAgent,#shellPorts), #changesList, .browser-split-stage, .browser-oven-stage",
    );
    for (const element of body) {
      const entrance = element.animate?.([
        { transform: start, opacity: .5 },
        { transform: "none", opacity: 1 },
      ], {
        duration: 180,
        easing: "cubic-bezier(.22,1,.36,1)",
        id: "desk-entrance",
      });
      if (entrance) {
        entrances.add(entrance);
        entrance.onfinish = () => entrances.delete(entrance);
      }
    }
  }

  function setWorkbench(tab: WorkbenchTab | null, moveFocus = true): void {
    document.dispatchEvent(new Event("cobun:surface-change"));
    const wasHidden = workbench.hidden;
    const previous = wasHidden ? null : active;
    if (tab && wasHidden)
      returnFocus = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const verification = tab === "verification";
    if (verification) tab = "changes";
    if (tab && buttons[tabs.indexOf(tab)]?.hidden)
      tab = document.body.dataset.mode === "chat" ? "context" : "run";
    if (wasHidden && tab) openedOnBrowser = tab === "browser";
    if (tab) active = tab;
    else focused = false;
    workbench.dataset.tab = active;
    workbench.hidden = !tab;
    workspace.classList.toggle("is-preview-open", Boolean(tab));
    for (let index = 0; index < tabs.length; index++) {
      const selected = tabs[index] === active;
      panels[index].hidden = !tab || !selected;
      buttons[index].setAttribute("aria-selected", String(selected));
      buttons[index].classList.toggle("is-active", selected);
      buttons[index].tabIndex = selected ? 0 : -1;
      launchers[index]?.setAttribute(
        "aria-expanded",
        String(Boolean(tab) && selected),
      );
    }
    get("tasksButton").setAttribute("aria-expanded", String(Boolean(tab)));
    const group = get("verificationGroup") as HTMLDetailsElement;
    if (verification) group.open = true;
    get("verificationResultButton").setAttribute(
      "aria-expanded",
      String(tab === "changes" && group.open),
    );
    if (tab) runtime.closeSidebar();
    resize();
    workbench.dispatchEvent(
      new CustomEvent("cobun:workbench", { detail: { tab, moveFocus } }),
    );
    if (tab !== previous) {
      cancelEntrances();
      if (tab) revealPanel(tab, previous);
    }
    if (verification) group.scrollIntoView?.({ block: "nearest" });
    // A click on the native rail does not move WebKit focus. Keep keyboard
    // navigation on the selected tab without taking focus from the composer.
    const tabFocused = rail && buttons.some(button => button === document.activeElement);
    if (tab && (moveFocus || tabFocused)) buttons[tabs.indexOf(tab)].focus();
    if (!tab && !wasHidden && moveFocus) {
      const target = returnFocus?.isConnected && !returnFocus.closest("[inert], [hidden]")
        ? returnFocus
        : get("tasksButton");
      target.focus();
      returnFocus = null;
    }
  }

  function animateFocusTransition(expanding: boolean, fromLeft: number) {
    if (
      !window.matchMedia?.(motionQuery).matches
      || typeof workbench.animate !== "function"
      || typeof workbench.getBoundingClientRect !== "function"
    ) return;
    const afterRect = workbench.getBoundingClientRect();
    if (expanding) {
      const deltaLeft = Math.max(0, Math.round(fromLeft - afterRect.left));
      if (deltaLeft > 4) {
        workbench.animate([
          {
            clipPath: `inset(0px 0px 0px ${deltaLeft}px)`,
            transform: `translateX(${Math.min(20, Math.round(deltaLeft * 0.045))}px)`,
          },
          {
            clipPath: "inset(0px 0px 0px 0px)",
            transform: "translateX(0px)",
          },
        ], {
          duration: 290,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        });
      }
    } else if (typeof conversation.animate === "function") {
      conversation.animate([
        { opacity: 0.35, transform: "translateX(-14px)" },
        { opacity: 1, transform: "translateX(0px)" },
      ], {
        duration: 240,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });
    }
  }

  function toggleFocus(tab: WorkbenchTab, fromLeftOverride?: number) {
    if (workbench.hidden || active !== tab) {
      focused = false;
      setWorkbench(tab, false);
    }
    if (layout.narrow) return;
    const beforeLeft = typeof fromLeftOverride === "number"
      ? fromLeftOverride
      : typeof workbench.getBoundingClientRect === "function"
      ? workbench.getBoundingClientRect().left
      : 0;
    document.dispatchEvent(new Event("cobun:surface-change"));
    focused = !focused;
    resize();
    animateFocusTransition(focused, beforeLeft);
  }

  function resizeTo(percent: number): void {
    preferred = split(workspace.clientWidth, percent).percent;
    resize();
    runtime.saveWidth(preferred);
    workbench.dispatchEvent(new CustomEvent("cobun:desk-resize", { detail: { width: preferred } }));
  }
  // The host owns screen geometry. Keep in-window controls available until it confirms placement.
  const rail = (window as Window & {
    webkit?: {
      messageHandlers?: {
        cobunDeskRail?: {
          postMessage: (
            payload: unknown,
          ) => Promise<{ external: boolean; inset?: number; order?: string[] }>;
        };
      };
    };
  }).webkit?.messageHandlers?.cobunDeskRail;
  const togglePanel = () => {
    if (!workbench.hidden && !layout.narrow) toggleFocus(active);
  };
  workbench.addEventListener("dblclick", event => {
    const target = event.target as Element;
    if (target.closest("button,input,a,select,textarea,summary,[role=tab],.browser-address"))
      return;
    if (
      target.closest(
        ".workbench-header,.desk-bar,.inspector-tabs,.browser-tab-bar,.browser-navigation,.desk-browser-document>.desk-line:first-child,.changes-summary-section>.section-heading",
      )
    )
      togglePanel();
  });
  window.addEventListener("cobun:workbench-focus", togglePanel);
  if (rail) {
    expand = focus.cloneNode(true) as HTMLButtonElement;
    expand.removeAttribute("id");
    expand.querySelector("span")?.remove();
    expand.className = "icon-button desk-expand";
    expand.onclick = togglePanel;
    close = hide.cloneNode(true) as HTMLButtonElement;
    close.removeAttribute("id");
    const closeSvg = close.querySelector(".workbench-hide-close svg");
    if (closeSvg) close.replaceChildren(closeSvg);
    close.className = "icon-button desk-close";
    close.hidden = true;
    close.onclick = () => hide.click();
    workbench.append(expand, close);
    const group = workbench.querySelector<HTMLElement>(".workbench-tabs")!;
    let last = "";
    let revision = 0;
    let suspended = false;
    const available = () =>
      !suspended && document.body.dataset.mode === "task"
      && !workbench.closest("[inert], .project-is-archived") && !workspace.closest("[hidden]");
    function placement(external: boolean, inset = 0, order?: string[]) {
      const outside = external && available();
      railInset = outside && Number.isFinite(inset) ? Math.max(0, Math.min(240, inset)) : 0;
      shell.style.setProperty("--rail-inset", railInset + "px");
      if (Array.isArray(order)) {
        railOrder = [
          ...new Set(order.map(id => tabs.findIndex(tab => tab === id)).filter(i => i >= 0)),
        ];
      }
      workbench.classList.toggle("has-desk-rail", outside);
      shell.classList.toggle("has-desk-rail", outside);
      group.setAttribute("aria-orientation", outside ? "vertical" : "horizontal");
    }
    function syncRail() {
      const items = tabs.flatMap((id, i) => {
        const button = buttons[i];
        if (button.hidden) return [];
        const count = Number(button.querySelector(".is-nonzero")?.textContent);
        const badge = count > 0 && count < 1000
          ? String(count)
          : count || button.querySelector(".is-error,.is-pending,.is-running,.is-done")
          ? "•"
          : undefined;
        return [{ id, label: button.dataset.hint || id, ...(badge ? { badge } : {}) }];
      });
      const visible = available() && items.length > 0
        && (workbench.hidden || items.some(item => item.id === active));
      const request = visible
        ? {
          visible,
          active: items.find(item => item.id === active)?.id ?? items[0].id,
          open: !workbench.hidden,
          tabs: items,
          language: document.documentElement.lang,
          dark: document.documentElement.dataset.theme === "dark",
        }
        : { visible };
      const key = JSON.stringify(request);
      if (last === key) return;
      last = key;
      const token = ++revision;
      if (!visible) placement(false);
      void Promise.resolve().then(() => rail!.postMessage(request)).then(reply => {
        if (token === revision) placement(reply?.external === true, reply?.inset, reply?.order);
      }).catch(() => {
        if (token === revision) {
          last = "";
          placement(false);
        }
      });
    }
    const watch = new MutationObserver(syncRail);
    watch.observe(group, {
      subtree: true,
      childList: true,
      attributeFilter: ["hidden", "class", "data-hint"],
    });
    watch.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    for (let node: HTMLElement | null = workbench; node; node = node.parentElement)
      watch.observe(node, {
        attributeFilter: [
          "inert",
          "hidden",
          "data-tab",
          "data-theme",
          "data-mode",
          ...(node === shell ? ["class"] : []),
        ],
      });
    // Older desktop hosts emit a select before the double-click. Keep their split state.
    let closedExpanded: WorkbenchTab | null = null;
    window.addEventListener("cobun:rail", event => {
      const detail = (event as CustomEvent<
        {
          external: boolean;
          select?: string;
          toggleFocus?: boolean;
          inset?: number;
          order?: string[];
        }
      >).detail;
      if (typeof detail?.external !== "boolean") return;
      ++revision;
      placement(detail.external, detail.inset, detail.order);
      const i = tabs.findIndex(tab => tab === detail.select);
      if (detail.external && available() && i >= 0 && !buttons[i].hidden) {
        const tab = tabs[i];
        if (detail.toggleFocus === true) {
          const restoreSplit = workbench.hidden && closedExpanded === tab;
          closedExpanded = null;
          return restoreSplit ? setWorkbench(tab, false) : toggleFocus(tab);
        }
        const close = !workbench.hidden && tab === active;
        closedExpanded = close && focused ? tab : null;
        const restore = close && (conversation.inert || workbench.contains(document.activeElement));
        setWorkbench(close ? null : tab, false);
        if (restore) get("prompt").focus();
      }
    });
    window.addEventListener("pagehide", () => {
      suspended = true;
      syncRail();
    });
    window.addEventListener("pageshow", () => {
      suspended = false;
      syncRail();
    });
    syncRail();
  }

  buttons.forEach((button, index) => {
    button.addEventListener("click", event => {
      if (event.detail !== 2 && (workbench.hidden || active !== tabs[index]))
        setWorkbench(tabs[index], false);
    });
    button.addEventListener("dblclick", () => toggleFocus(tabs[index]));
    button.addEventListener("keydown", (event) => {
      const vertical = rail && workbench.classList.contains("has-desk-rail");
      const prev = vertical ? "ArrowUp" : "ArrowLeft";
      if (![prev, vertical ? "ArrowDown" : "ArrowRight", "Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      const order = tabs.map((_, i) => i);
      const visible = [...new Set(vertical ? [...railOrder, ...order] : order)].filter(i =>
        !buttons[i].hidden
      );
      const next = visible[
        event.key === "Home" ? 0 : event.key === "End"
          ? visible.length - 1
          : (visible.indexOf(index) + (event.key === prev ? -1 : 1) + visible.length)
            % visible.length
      ];
      setWorkbench(tabs[next]);
    });
  });
  get("browserPreviewButton").addEventListener(
    "click",
    () => setWorkbench(!workbench.hidden && active === "browser" ? null : "browser"),
  );
  const closeWorkbench = () => {
    const returnToDraft = conversation.inert
      && !returnFocus?.closest("#approvalPanel, #reviewResults");
    setWorkbench(null, !returnToDraft);
    if (returnToDraft) get("prompt").focus();
  };
  hide.addEventListener("click", closeWorkbench);
  focus.addEventListener("click", () => toggleFocus(active));
  window.addEventListener("cobun:browser-escape", () => {
    if (active === "browser" && focused && !layout.narrow) toggleFocus(active);
  });
  divider.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    resizeTo(
      event.key === "Home"
        ? layout.min
        : event.key === "End"
        ? layout.max
        : layout.percent + (event.key === "ArrowLeft" ? 2 : -2),
    );
  });
  const SNAP_DEAD_ZONE = 20;
  const SNAP_ARM_PX = 82;
  const SNAP_DISARM_PX = 62;
  let previewDrag: {
    right: number;
    width: number;
    edgeOffset: number;
    min: number;
    max: number;
    narrow: boolean;
    restorePreferred: number;
    moved: boolean;
    armed: "collapse" | "expand" | null;
    jelly: Parameters<Parameters<typeof runtime.bindWorkspaceDivider>[3]>[2] | null;
  } | null = null;
  const clearPreviewPull = (committed = false) => {
    divider.removeAttribute?.("data-snap");
    previewDrag?.jelly?.hide(committed);
  };
  runtime.bindWorkspaceDivider(
    divider,
    workspace,
    "is-preview-resizing",
    (x, y, jelly) => {
      if (!previewDrag) {
        const rect = workspace.getBoundingClientRect();
        if (rect.width <= 0) return;
        const trackLeft = rect.right - (layout.percent / 100) * rect.width;
        const wbLeft = typeof workbench.getBoundingClientRect === "function"
          ? workbench.getBoundingClientRect().left
          : trackLeft;
        previewDrag = {
          right: rect.right,
          width: rect.width,
          edgeOffset: wbLeft - trackLeft,
          min: layout.min,
          max: layout.max,
          narrow: layout.narrow,
          restorePreferred: preferred,
          moved: false,
          armed: null,
          jelly,
        };
      }
      previewDrag.moved = true;
      const trackX = x - previewDrag.edgeOffset;
      const minEdgeX = previewDrag.right - (previewDrag.min / 100) * previewDrag.width;
      const maxEdgeX = previewDrag.right - (previewDrag.max / 100) * previewDrag.width;
      const rightOvershoot = trackX - minEdgeX;
      if (rightOvershoot > SNAP_DEAD_ZONE) {
        preferred = previewDrag.min;
        layout = { ...layout, percent: preferred };
        workspace.style.setProperty("--preview-width", preferred + "%");
        divider.setAttribute("aria-valuenow", String(Math.round(preferred)));
        if (rightOvershoot >= SNAP_ARM_PX) previewDrag.armed = "collapse";
        else if (rightOvershoot < SNAP_DISARM_PX || previewDrag.armed !== "collapse") {
          previewDrag.armed = null;
        }
        const tension = Math.min(
          1,
          (rightOvershoot - SNAP_DEAD_ZONE) / (SNAP_ARM_PX - SNAP_DEAD_ZONE),
        );
        divider.setAttribute?.(
          "data-snap",
          previewDrag.armed === "collapse" ? "collapse-ready" : "collapse",
        );
        jelly.pull({
          edgeX: minEdgeX + previewDrag.edgeOffset,
          clientX: x,
          clientY: y,
          dir: 1,
          progress: tension,
          detached: previewDrag.armed === "collapse",
          tone: "collapse",
          icon: "right",
        });
        return;
      }
      const leftOvershoot = maxEdgeX - trackX;
      if (!previewDrag.narrow && !focused && leftOvershoot > SNAP_DEAD_ZONE) {
        preferred = previewDrag.max;
        layout = { ...layout, percent: preferred };
        workspace.style.setProperty("--preview-width", preferred + "%");
        divider.setAttribute("aria-valuenow", String(Math.round(preferred)));
        if (leftOvershoot >= SNAP_ARM_PX) previewDrag.armed = "expand";
        else if (leftOvershoot < SNAP_DISARM_PX || previewDrag.armed !== "expand") {
          previewDrag.armed = null;
        }
        const tension = Math.min(
          1,
          (leftOvershoot - SNAP_DEAD_ZONE) / (SNAP_ARM_PX - SNAP_DEAD_ZONE),
        );
        divider.setAttribute?.(
          "data-snap",
          previewDrag.armed === "expand" ? "expand-ready" : "expand",
        );
        jelly.pull({
          edgeX: maxEdgeX + previewDrag.edgeOffset,
          clientX: x,
          clientY: y,
          dir: -1,
          progress: tension,
          detached: previewDrag.armed === "expand",
          tone: "expand",
          icon: "expand",
        });
        return;
      }
      previewDrag.armed = null;
      clearPreviewPull(false);
      const rawPercent = ((previewDrag.right - trackX) / previewDrag.width) * 100;
      const clamped = Math.max(previewDrag.min, Math.min(previewDrag.max, rawPercent));
      preferred = Number(clamped.toFixed(2));
      layout = { ...layout, percent: preferred };
      workspace.style.setProperty("--preview-width", preferred + "%");
      divider.setAttribute("aria-valuenow", String(Math.round(preferred)));
    },
    () => {
      const dragState = previewDrag;
      const visualLeft =
        dragState?.armed === "expand" && typeof workbench.getBoundingClientRect === "function"
          ? workbench.getBoundingClientRect().left
          : undefined;
      const committed = Boolean(dragState?.moved && dragState.armed);
      clearPreviewPull(committed);
      previewDrag = null;
      if (!dragState?.moved) return;
      if (dragState.armed === "collapse") {
        preferred = dragState.restorePreferred;
        closeWorkbench();
        return;
      }
      if (dragState.armed === "expand") {
        preferred = dragState.restorePreferred;
        toggleFocus(active, visualLeft);
        return;
      }
      resizeTo(preferred);
    },
  );
  divider.addEventListener("dblclick", () => {
    if (!workbench.hidden) closeWorkbench();
  });
  const observer = new ResizeObserver(() => {
    if (
      shell.classList.contains("is-sidebar-resizing")
      || workspace.classList.contains("is-preview-resizing")
    ) return;
    resize();
  });
  observer.observe(workspace);
  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("beforeunload", () => observer.disconnect());
  return {
    setWorkbench,
    restoreDesk(tab: WorkbenchTab, open: boolean, width?: number) {
      focused = false;
      preferred = width ?? runtime.readWidth();
      active = tab;
      setWorkbench(open ? tab : null, false);
    },
    toggleTaskDetails() {
      const open = Boolean(workbench.hidden);
      const review = document.getElementById("candidateReview");
      if (open && review?.dataset.key && !review.hidden) {
        setWorkbench("run");
        get("tasksTab").click();
        review.querySelector("button")?.focus();
      } else setWorkbench(open ? active : null);
    },
    showConversation() {
      focused = false;
      if (layout.narrow) setWorkbench(null, false);
      else resize();
    },
  };
}

export const WEB_UI_CLIENT_WORKBENCH_SCRIPT =
  `const bindWorkspaceDivider = (${bindWorkspaceDivider.toString()});
let previewWidthPersistTimer;
const { setWorkbench, toggleTaskDetails, showConversation, restoreDesk } = (${createWorkbenchController.toString()})({ bindWorkspaceDivider, geometry: (${createPreviewGeometry.toString()})(), readWidth: () => { const saved = Number(document.body?.dataset?.savedPreviewWidth); return Number.isFinite(saved) ? saved : Number(readLocalStorage('cobun.webui.previewWidth', 'NaN')); }, saveWidth: (width) => { writeLocalStorage('cobun.webui.previewWidth', String(width)); const rounded = Number(width.toFixed(1)); if (Number.isFinite(rounded) && rounded >= 10 && rounded <= 90 && state.ready) { clearTimeout(previewWidthPersistTimer); previewWidthPersistTimer = setTimeout(() => { void api('changeProject', { json: { action: 'layout', previewWidth: rounded } }).catch(() => {}); }, 150); } }, syncSidebarInteractivity, closeSidebar });\n`;
