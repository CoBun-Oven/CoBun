/** Dependencies injected into the client desktop polish controller. */
export interface DesktopPolishDeps {
  readWidth: () => string;
  saveWidth: (value: string) => void;
  openProjectDialog: () => void;
  toggleNavigation: () => void;
  toggleTaskDetails: () => void;
}

/**
 * Strictly typed browser controller for CoBun Desktop UI polish:
 * sidebar width resizer, Chat -> Task promotion pill, workbench change badge,
 * full-access danger highlight, drag-over halos, approval baked gleam, and
 * native macOS menu command dispatch.
 */
export function createDesktopPolishController(deps: DesktopPolishDeps) {
  const DEFAULT_SIDEBAR_WIDTH = 228;
  const MIN_SIDEBAR_WIDTH = 196;
  const MAX_SIDEBAR_WIDTH = 320;

  const clampWidth = (width: number) =>
    Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));

  let currentWidth = DEFAULT_SIDEBAR_WIDTH;
  const appShell = document.getElementById("appShell");
  const resizer = document.getElementById("sidebarResizer");

  const applySidebarWidth = (width: number, persist: boolean) => {
    currentWidth = clampWidth(width);
    if (appShell) appShell.style.setProperty("--sidebar-width", `${currentWidth}px`);
    if (resizer) resizer.setAttribute("aria-valuenow", String(currentWidth));
    if (persist) deps.saveWidth(String(currentWidth));
  };

  if (appShell && resizer) {
    const saved = Number.parseFloat(deps.readWidth());
    if (Number.isFinite(saved) && saved > 0) {
      applySidebarWidth(saved, false);
    }
    let dragging = false;
    resizer.addEventListener("pointerdown", (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = true;
      resizer.setPointerCapture?.(event.pointerId);
      resizer.classList.add("is-dragging");
      appShell.classList.add("is-sidebar-resizing");
    });
    resizer.addEventListener("pointermove", (event: PointerEvent) => {
      if (!dragging) return;
      const rect = appShell.getBoundingClientRect();
      applySidebarWidth(event.clientX - rect.left, false);
    });
    const finishResize = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      if (resizer.hasPointerCapture?.(event.pointerId)) {
        resizer.releasePointerCapture(event.pointerId);
      }
      resizer.classList.remove("is-dragging");
      appShell.classList.remove("is-sidebar-resizing");
      deps.saveWidth(String(currentWidth));
    };
    resizer.addEventListener("pointerup", finishResize);
    resizer.addEventListener("pointercancel", finishResize);
    resizer.addEventListener("lostpointercapture", () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove("is-dragging");
      appShell.classList.remove("is-sidebar-resizing");
      deps.saveWidth(String(currentWidth));
    });
    resizer.addEventListener("dblclick", () => {
      applySidebarWidth(DEFAULT_SIDEBAR_WIDTH, true);
    });
    resizer.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        applySidebarWidth(currentWidth - 8, true);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        applySidebarWidth(currentWidth + 8, true);
      } else if (event.key === "Home") {
        event.preventDefault();
        applySidebarWidth(DEFAULT_SIDEBAR_WIDTH, true);
      }
    });
  }

  const promoteButton = document.getElementById("promoteTaskButton");
  const emptyState = document.getElementById("emptyState");
  const syncPromotePill = () => {
    if (!promoteButton) return;
    const isChat = document.body.dataset.mode === "chat";
    const chatOnly = document.body.dataset.chatOnly === "true";
    const hasConversation = Boolean(emptyState?.hidden);
    promoteButton.hidden = !(isChat && !chatOnly && hasConversation);
  };
  promoteButton?.addEventListener("click", () => {
    document.getElementById("taskMode")?.click();
  });

  const changesTabCount = document.getElementById("changesTabCount");
  const workbenchBadge = document.getElementById("workbenchToggleBadge");
  const syncWorkbenchBadge = () => {
    if (!workbenchBadge) return;
    const count = Number.parseInt(changesTabCount?.textContent || "0", 10) || 0;
    workbenchBadge.textContent = String(count);
    workbenchBadge.hidden = count <= 0;
  };

  const permissionSelect = document.getElementById("permissionSelect") as
    | HTMLSelectElement
    | null;
  const permissionTrigger = document.getElementById("permissionSelectTrigger");
  const syncPermissionDanger = () => {
    if (!permissionTrigger || !permissionSelect) return;
    permissionTrigger.classList.toggle("danger-mode", permissionSelect.value === "auto");
  };
  permissionSelect?.addEventListener("change", syncPermissionDanger);

  if (typeof MutationObserver !== "undefined") {
    if (emptyState && promoteButton) {
      new MutationObserver(syncPromotePill).observe(emptyState, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }
    if (promoteButton) {
      new MutationObserver(syncPromotePill).observe(document.body, {
        attributes: true,
        attributeFilter: ["data-mode", "data-chat-only"],
      });
    }
    if (changesTabCount && workbenchBadge) {
      new MutationObserver(syncWorkbenchBadge).observe(changesTabCount, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
    const permValue = permissionTrigger?.querySelector(".select-value");
    if (permValue) {
      new MutationObserver(syncPermissionDanger).observe(permValue, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
  }

  window.addEventListener("cobun:workspace-mode-changed", syncPromotePill);
  window.addEventListener("cobun:projects-updated", syncPermissionDanger);

  const composer = document.getElementById("composer");
  if (composer) {
    composer.addEventListener("dragenter", () => composer.classList.add("drag-over"));
    composer.addEventListener("dragover", () => composer.classList.add("drag-over"));
    composer.addEventListener("dragleave", (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && composer.contains(event.relatedTarget))) {
        composer.classList.remove("drag-over");
      }
    });
    composer.addEventListener("drop", () => composer.classList.remove("drag-over"));
  }

  const dropFolderHint = document.getElementById("dropFolderHint");
  if (dropFolderHint) {
    dropFolderHint.addEventListener("dragenter", (event: DragEvent) => {
      event.preventDefault();
      dropFolderHint.classList.add("drag-over");
    });
    dropFolderHint.addEventListener("dragover", (event: DragEvent) => {
      event.preventDefault();
      dropFolderHint.classList.add("drag-over");
    });
    dropFolderHint.addEventListener("dragleave", (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && dropFolderHint.contains(event.relatedTarget))) {
        dropFolderHint.classList.remove("drag-over");
      }
    });
    dropFolderHint.addEventListener("drop", (event: DragEvent) => {
      event.preventDefault();
      dropFolderHint.classList.remove("drag-over");
      deps.openProjectDialog();
    });
  }

  const approvalPanel = document.getElementById("approvalPanel");
  const approveApprovalButton = document.getElementById("approveApprovalButton");
  approveApprovalButton?.addEventListener("click", () => {
    if (!approvalPanel) return;
    approvalPanel.classList.remove("baked-gleam");
    void approvalPanel.offsetWidth;
    approvalPanel.classList.add("baked-gleam");
  });
  approvalPanel?.addEventListener("animationend", (event: AnimationEvent) => {
    if (event.animationName === "review-baked-rim") {
      approvalPanel.classList.remove("baked-gleam");
    }
  });

  window.addEventListener("cobun:desktop-command", (event: Event) => {
    const command = (event as CustomEvent<string>).detail;
    if (command === "settings") {
      document.getElementById("inspectorButton")?.click();
    } else if (command === "new-chat") {
      document.getElementById("newTaskButton")?.click();
    } else if (command === "command-palette") {
      document.getElementById("commandsButton")?.click();
    } else if (command === "toggle-sidebar") {
      deps.toggleNavigation();
    } else if (command === "toggle-workbench" && document.body.dataset.mode === "task") {
      deps.toggleTaskDetails();
    }
  });

  type DragRegionsBridge = {
    postMessage: (message: Record<string, unknown>) => Promise<unknown> | void;
  };
  const dragBridge = (
    window as unknown as {
      webkit?: { messageHandlers?: { cobunDesktopWindowDrag?: DragRegionsBridge } };
    }
  ).webkit?.messageHandlers?.cobunDesktopWindowDrag;
  let dragRaf = 0;
  let lastDragSignature = "";
  const syncWindowDragRegions = () => {
    dragRaf = 0;
    if (!dragBridge || typeof document.querySelectorAll !== "function") return;
    const blockingSelector = [
      "dialog[open]",
      "#inspector.is-open",
      ".inspector-backdrop.is-open",
      "#commandPalette:not([hidden])",
      "#sessionDeleteDialog:not([hidden])",
      "#fullAccessDialog:not([hidden])",
      "#projectDialog:not([hidden])",
    ].join(", ");
    const blocked = Boolean(document.querySelector?.(blockingSelector));
    const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
    if (!blocked) {
      const noDragSelector = [
        ".brand-row :is(button, a, summary, input, [role='button'], [tabindex]:not([tabindex='-1']))",
        ".topbar :is(button, a, summary, input, [role='button'], [role='tab'], .select-trigger, [tabindex]:not([tabindex='-1']))",
        ".workbench-header :is(button, a, summary, input, [role='button'], [role='tab'], [tabindex]:not([tabindex='-1']))",
        ".sidebar-resizer",
        ".browser-preview-divider",
        ".runtime-popover",
        ".workspace-location-detail",
        ".select-menu",
      ].join(", ");
      const nodes = document.querySelectorAll(noDragSelector);
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i] as HTMLElement;
        if (el.closest("[hidden]")) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.top >= 56 || rect.bottom <= 0) continue;
        const top = Math.max(0, Math.round(rect.top));
        const bottom = Math.min(56, Math.round(rect.bottom));
        if (bottom <= top) continue;
        rects.push({
          x: Math.round(rect.left),
          y: top,
          width: Math.round(rect.width),
          height: bottom - top,
        });
      }
    }
    const signature = JSON.stringify({ blocked, rects });
    if (signature === lastDragSignature) return;
    lastDragSignature = signature;
    try {
      const res = dragBridge.postMessage({ blocked, rects });
      if (res && typeof (res as Promise<unknown>).catch === "function") {
        (res as Promise<unknown>).catch(() => {});
      }
    } catch {}
  };
  const scheduleDragRegionsSync = () => {
    if (!dragBridge) return;
    if (typeof requestAnimationFrame === "function") {
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(syncWindowDragRegions);
    } else {
      syncWindowDragRegions();
    }
  };
  if (dragBridge) {
    window.addEventListener("resize", scheduleDragRegionsSync, { passive: true });
    window.addEventListener("cobun:workspace-mode-changed", scheduleDragRegionsSync);
    window.addEventListener("cobun:projects-updated", scheduleDragRegionsSync);
    document.getElementById("workbench")?.addEventListener(
      "cobun:workbench",
      scheduleDragRegionsSync,
    );
    document.addEventListener?.("cobun:surface-change", scheduleDragRegionsSync);
    if (typeof ResizeObserver !== "undefined" && document.body) {
      const ro = new ResizeObserver(scheduleDragRegionsSync);
      ro.observe(document.body);
      const wb = document.getElementById("workbench");
      if (wb) ro.observe(wb);
    }
    if (typeof MutationObserver !== "undefined" && document.body) {
      new MutationObserver(scheduleDragRegionsSync).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [
          "hidden",
          "open",
          "class",
          "style",
          "aria-expanded",
          "data-mode",
          "data-tab",
        ],
      });
    }
    syncWindowDragRegions();
  }

  syncPromotePill();
  syncWorkbenchBadge();
  syncPermissionDanger();

  const isAppleKeyboard = typeof navigator === "object"
    && /(Mac|iPhone|iPad)/i.test(navigator.platform || "");
  let shortcutRevealTimer: ReturnType<typeof setTimeout> | undefined;
  const setShortcutsVisible = (visible: boolean) => {
    if (shortcutRevealTimer !== undefined && typeof clearTimeout === "function") {
      clearTimeout(shortcutRevealTimer);
      shortcutRevealTimer = undefined;
    }
    if (!document.body) return;
    if (visible) document.body.dataset.showShortcuts = "true";
    else delete document.body.dataset.showShortcuts;
  };
  const isShortcutModifier = (key: string) =>
    isAppleKeyboard ? key === "Meta" : key === "Control" || key === "Alt";
  window.addEventListener("keydown", (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (isShortcutModifier(keyEvent.key)) {
      if (keyEvent.repeat || document.body?.dataset.showShortcuts === "true") return;
      if (typeof setTimeout === "function") {
        if (shortcutRevealTimer !== undefined && typeof clearTimeout === "function") {
          clearTimeout(shortcutRevealTimer);
        }
        shortcutRevealTimer = setTimeout(() => {
          shortcutRevealTimer = undefined;
          setShortcutsVisible(true);
        }, 180);
      } else {
        setShortcutsVisible(true);
      }
      return;
    }
    setShortcutsVisible(false);
  });
  window.addEventListener("keyup", (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (isShortcutModifier(keyEvent.key)) {
      setShortcutsVisible(false);
    }
  });
  window.addEventListener("blur", () => setShortcutsVisible(false));
  document.addEventListener?.("visibilitychange", () => {
    if (document.hidden) setShortcutsVisible(false);
  });

  return {
    applySidebarWidth,
    syncPromotePill,
    syncWorkbenchBadge,
    syncPermissionDanger,
    syncWindowDragRegions,
    setShortcutsVisible,
  };
}

export const WEB_UI_CLIENT_DESKTOP_POLISH_SCRIPT =
  `  const initDesktopPolish = () => (${createDesktopPolishController.toString()})({
    readWidth: () => readLocalStorage('cobun.webui.sidebarWidth', ''),
    saveWidth: (value) => writeLocalStorage('cobun.webui.sidebarWidth', value),
    openProjectDialog,
    toggleNavigation,
    toggleTaskDetails,
  });\n`;
