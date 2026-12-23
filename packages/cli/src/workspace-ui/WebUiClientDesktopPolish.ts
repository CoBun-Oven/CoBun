import type { bindWorkspaceDivider } from "./WebUiDivider.js";

/** Dependencies injected into the client desktop polish controller. */
export interface DesktopPolishDeps {
  bindWorkspaceDivider: typeof bindWorkspaceDivider;
  readWidth: () => string;
  saveWidth: (value: string) => void;
  dropProjectFolder: (trigger: HTMLElement) => void;
  promoteChat: (trigger: HTMLElement) => void;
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
  // A quick click may start and end in one frame. Animate only the glyph on release.
  window.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest(
      "#mp-media button, #mp-lens, #mp-clear, .workbench-tabs .inspector-tab, .composer-chip",
    );
    const glyph = button?.querySelector("svg");
    if (!glyph || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const anim of glyph.getAnimations()) if (anim.id === "icon-release") anim.cancel();
    glyph.animate([{ scale: .82 }, { scale: 1.11, offset: .48 }, { scale: 1 }], {
      id: "icon-release",
      duration: 245,
      easing: "ease-out",
    });
  }, true);
  const DEFAULT_SIDEBAR_WIDTH = 228;
  const MIN_SIDEBAR_WIDTH = 196;
  const MAX_SIDEBAR_WIDTH = 320;
  const SNAP_DEAD_ZONE = 20;
  const SNAP_ARM_THRESHOLD = 82;
  const SNAP_DISARM_THRESHOLD = 62;

  const clampWidth = (width: number) =>
    Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));

  let currentWidth = DEFAULT_SIDEBAR_WIDTH;
  const appShell = document.getElementById("appShell");
  const resizer = document.getElementById("sidebarResizer");

  const applySidebarWidth = (width: number, persist: boolean, limitOverride?: number) => {
    const limit = limitOverride
      ?? (Number(resizer?.getAttribute("aria-valuemax")) || MAX_SIDEBAR_WIDTH);
    currentWidth = clampWidth(Math.min(limit, width));
    if (appShell) appShell.style.setProperty("--sidebar-width", `${currentWidth}px`);
    if (resizer) resizer.setAttribute("aria-valuenow", String(currentWidth));
    if (persist) {
      deps.saveWidth(String(currentWidth));
      if (typeof Event === "function") window.dispatchEvent?.(new Event("resize"));
    }
  };

  if (appShell && resizer) {
    const saved = Number.parseFloat(deps.readWidth());
    if (Number.isFinite(saved) && saved > 0) {
      applySidebarWidth(saved, false);
    }
    let sidebarDrag: {
      left: number;
      limit: number;
      restoreWidth: number;
      moved: boolean;
      armed: boolean;
      jelly: Parameters<Parameters<typeof deps.bindWorkspaceDivider>[3]>[2] | null;
    } | null = null;
    const clearSidebarPull = (committed = false) => {
      resizer.removeAttribute?.("data-snap");
      sidebarDrag?.jelly?.hide(committed);
    };
    deps.bindWorkspaceDivider(
      resizer,
      appShell,
      "is-sidebar-resizing",
      (x, y, jelly) => {
        if (!sidebarDrag) {
          sidebarDrag = {
            left: appShell.getBoundingClientRect().left,
            limit: Number(resizer.getAttribute("aria-valuemax")) || MAX_SIDEBAR_WIDTH,
            restoreWidth: currentWidth,
            moved: false,
            armed: false,
            jelly,
          };
        }
        sidebarDrag.moved = true;
        const rawWidth = x - sidebarDrag.left;
        const overshoot = MIN_SIDEBAR_WIDTH - rawWidth;
        if (overshoot > SNAP_DEAD_ZONE) {
          applySidebarWidth(MIN_SIDEBAR_WIDTH, false, sidebarDrag.limit);
          if (overshoot >= SNAP_ARM_THRESHOLD) sidebarDrag.armed = true;
          else if (overshoot < SNAP_DISARM_THRESHOLD) sidebarDrag.armed = false;
          const tension = Math.min(
            1,
            (overshoot - SNAP_DEAD_ZONE) / (SNAP_ARM_THRESHOLD - SNAP_DEAD_ZONE),
          );
          resizer.setAttribute?.("data-snap", sidebarDrag.armed ? "collapse-ready" : "collapse");
          jelly.pull({
            edgeX: sidebarDrag.left + MIN_SIDEBAR_WIDTH,
            clientX: x,
            clientY: y,
            dir: -1,
            progress: tension,
            detached: sidebarDrag.armed,
            tone: "collapse",
            icon: "left",
          });
          return;
        }
        sidebarDrag.armed = false;
        clearSidebarPull(false);
        applySidebarWidth(rawWidth, false, sidebarDrag.limit);
      },
      () => {
        const dragState = sidebarDrag;
        const shouldCollapse = Boolean(
          dragState?.moved && dragState.armed && !appShell.classList.contains("sidebar-collapsed"),
        );
        clearSidebarPull(shouldCollapse);
        sidebarDrag = null;
        if (!dragState?.moved) return;
        if (shouldCollapse) {
          applySidebarWidth(dragState.restoreWidth, false);
          deps.toggleNavigation();
          return;
        }
        applySidebarWidth(currentWidth, true);
      },
    );
    resizer.addEventListener("dblclick", () => {
      if (!appShell.classList.contains("sidebar-collapsed")) deps.toggleNavigation();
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
  const syncPromotePill = () => {
    if (!promoteButton) return;
    const isChat = document.body.dataset.mode === "chat";
    const chatOnly = document.body.dataset.chatOnly === "true";
    promoteButton.hidden = !isChat || chatOnly;
  };
  promoteButton?.addEventListener("click", () => {
    if (!promoteButton.hidden) deps.promoteChat(promoteButton);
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

  const trackedObservers: Array<{ disconnect: () => void }> = [];
  const trackObserver = <T extends { disconnect: () => void }>(observer: T): T => {
    trackedObservers.push(observer);
    return observer;
  };

  if (typeof MutationObserver !== "undefined") {
    if (promoteButton) {
      trackObserver(new MutationObserver(syncPromotePill)).observe(document.body, {
        attributes: true,
        attributeFilter: ["data-mode", "data-chat-only"],
      });
    }
    if (changesTabCount && workbenchBadge) {
      trackObserver(new MutationObserver(syncWorkbenchBadge)).observe(changesTabCount, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
    const permValue = permissionTrigger?.querySelector(".select-value");
    if (permValue) {
      trackObserver(new MutationObserver(syncPermissionDanger)).observe(permValue, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
  }

  const toggleAllChanges = document.getElementById("toggleAllChanges");
  const changesList = document.getElementById("changesList");
  const syncToggleAllLabel = () => {
    if (!toggleAllChanges || !changesList) return;
    const cards = Array.from(
      changesList.querySelectorAll("details.change-card"),
    ) as HTMLDetailsElement[];
    toggleAllChanges.hidden = cards.length < 2;
    if (cards.length < 2) return;
    const anyClosed = cards.some(card => !card.open);
    toggleAllChanges.textContent = anyClosed
      ? (toggleAllChanges.dataset.expand || "Expand all")
      : (toggleAllChanges.dataset.collapse || "Collapse all");
  };
  toggleAllChanges?.addEventListener("click", () => {
    if (!changesList) return;
    const cards = Array.from(
      changesList.querySelectorAll("details.change-card"),
    ) as HTMLDetailsElement[];
    if (!cards.length) return;
    const shouldOpen = cards.some(card => !card.open);
    for (const card of cards) card.open = shouldOpen;
    syncToggleAllLabel();
  });
  changesList?.addEventListener("toggle", syncToggleAllLabel, true);

  window.addEventListener("cobun:workspace-mode-changed", syncPromotePill);
  window.addEventListener("cobun:projects-updated", syncPermissionDanger);

  const hasFileDrag = (event: DragEvent): boolean => {
    const dt = event.dataTransfer;
    if (!dt) return false;
    if (dt.types && Array.from(dt.types).includes("Files")) return true;
    return Array.from(dt.items || []).some(item => item.kind === "file");
  };
  document.addEventListener?.("dragover", (event: Event) => {
    const dragEvent = event as DragEvent;
    if (hasFileDrag(dragEvent)) dragEvent.preventDefault();
  });
  document.addEventListener?.("drop", (event: Event) => {
    const dragEvent = event as DragEvent;
    if (hasFileDrag(dragEvent)) dragEvent.preventDefault();
  });

  const composer = document.getElementById("composer");
  if (composer) {
    composer.addEventListener("dragenter", (event: DragEvent) => {
      if (hasFileDrag(event)) composer.classList.add("drag-over");
    });
    composer.addEventListener("dragover", (event: DragEvent) => {
      if (hasFileDrag(event)) {
        event.preventDefault();
        composer.classList.add("drag-over");
      }
    });
    composer.addEventListener("dragleave", (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && composer.contains(event.relatedTarget))) {
        composer.classList.remove("drag-over");
      }
    });
    composer.addEventListener("drop", () => composer.classList.remove("drag-over"));
  }

  const dropFolderHint = document.getElementById("dropFolderHint");
  if (dropFolderHint) {
    const markFolderTarget = (event: DragEvent) => {
      if (!hasFileDrag(event) || dropFolderHint.matches(":disabled")) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      dropFolderHint.classList.add("drag-over");
    };
    dropFolderHint.addEventListener("dragenter", markFolderTarget);
    dropFolderHint.addEventListener("dragover", markFolderTarget);
    dropFolderHint.addEventListener("dragleave", (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && dropFolderHint.contains(event.relatedTarget))) {
        dropFolderHint.classList.remove("drag-over");
      }
    });
    dropFolderHint.addEventListener("drop", (event: DragEvent) => {
      event.preventDefault();
      dropFolderHint.classList.remove("drag-over");
      if (hasFileDrag(event) && !dropFolderHint.matches(":disabled"))
        deps.dropProjectFolder(dropFolderHint);
    });
  }

  const approvalPanel = document.getElementById("approvalPanel");
  const approveApprovalButton = document.getElementById("approveApprovalButton");

  const composerDock = document.getElementById("composerDock");
  const messageScroll = document.getElementById("messageScroll");
  if (composerDock && messageScroll && typeof ResizeObserver !== "undefined") {
    let lastDockHeight = composerDock.getBoundingClientRect?.().height || 0;
    trackObserver(
      new ResizeObserver(() => {
        const nextHeight = composerDock.getBoundingClientRect?.().height || 0;
        const prevHeight = lastDockHeight;
        lastDockHeight = nextHeight;
        const delta = nextHeight - prevHeight;
        if (prevHeight <= 0 || delta <= 1) return;
        const maxTop = Math.max(0, messageScroll.scrollHeight - messageScroll.clientHeight);
        if (maxTop <= 0) return;
        const prevGap = maxTop - messageScroll.scrollTop - delta;
        if (prevGap <= 24) {
          messageScroll.scrollTop = messageScroll.scrollHeight;
        }
      }),
    ).observe(composerDock);
  }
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

  const hasBlockingModal = () =>
    Boolean(
      document.querySelector?.(
        [
          "dialog[open]",
          "#inspector.is-open",
          ".inspector-backdrop.is-open",
          "#commandPalette:not([hidden])",
          "#sessionDeleteDialog:not([hidden])",
          "#fullAccessDialog:not([hidden])",
        ].join(", "),
      ),
    );

  window.addEventListener("cobun:desktop-command", (event: Event) => {
    const command = (event as CustomEvent<string>).detail;
    if (command === "settings") {
      document.getElementById("inspectorButton")?.click();
    } else if (command === "new-chat") {
      document.getElementById("newTaskButton")?.click();
    } else if (command === "command-palette") {
      const palette = document.getElementById("commandPalette");
      if (palette && !palette.hidden && palette.getAttribute?.("aria-hidden") === "false") {
        document.getElementById("commandPaletteClose")?.click();
      } else {
        document.getElementById(
          document.body.dataset.mode === "chat" ? "findConversation" : "commandsButton",
        )?.click();
      }
    } else if (command === "toggle-sidebar") {
      deps.toggleNavigation();
    } else if (command === "toggle-workbench" && document.body.dataset.mode === "task") {
      deps.toggleTaskDetails();
    } else if (document.body.dataset.mode === "task" && !hasBlockingModal()) {
      if (command === "focus-browser-address") {
        const panel = document.getElementById("browserPreviewPanel");
        if (panel?.hidden) {
          document.getElementById("browserTab")?.click();
        }
        const hero = document.getElementById("browserHeroInput") as HTMLInputElement | null;
        const addr = document.getElementById("browserAddress") as HTMLInputElement | null;
        const target = hero && hero.offsetParent !== null ? hero : addr;
        target?.focus();
        target?.select?.();
      } else if (command === "new-browser-tab") {
        const panel = document.getElementById("browserPreviewPanel");
        if (panel?.hidden) {
          document.getElementById("browserTab")?.click();
        }
        window.dispatchEvent(new Event("cobun:browser-new-tab"));
      } else if (command === "find-in-browser") {
        window.dispatchEvent(new Event("cobun:browser-find"));
      } else if (command === "inspect-browser-element") {
        window.dispatchEvent(new Event("cobun:browser-inspect"));
      } else if (command === "reload-browser") {
        window.dispatchEvent(new Event("cobun:browser-reload"));
      } else if (command === "browser-back") {
        window.dispatchEvent(new Event("cobun:browser-back"));
      } else if (command === "browser-forward") {
        window.dispatchEvent(new Event("cobun:browser-forward"));
      }
    }
  });

  type DesktopMessageBridge = {
    postMessage: (message: Record<string, unknown>) => Promise<unknown> | void;
  };
  const handlers = (
    window as unknown as {
      webkit?: {
        messageHandlers?: {
          cobunDesktopWindowDrag?: DesktopMessageBridge;
          cobunDesktopNotify?: DesktopMessageBridge;
          cobunDesktopMode?: DesktopMessageBridge;
        };
      };
    }
  ).webkit?.messageHandlers;
  const modeBridge = handlers?.cobunDesktopMode;
  if (modeBridge) {
    let lastDesktopModeSignature = "";
    const syncDesktopMode = () => {
      const mode = document.body.dataset.mode;
      const rawTheme = document.documentElement?.getAttribute?.("data-theme");
      const theme = rawTheme === "dark" || rawTheme === "light" ? rawTheme : "system";
      const signature = `${mode ?? ""}:${theme}`;
      if (signature === lastDesktopModeSignature) return;
      lastDesktopModeSignature = signature;
      try {
        modeBridge.postMessage({ mode, theme })?.catch(() => {});
      } catch {
        // A desktop window can be closing while the workspace switches.
      }
    };
    window.addEventListener("cobun:workspace-mode-changed", syncDesktopMode);
    if (typeof MutationObserver !== "undefined" && document.documentElement) {
      trackObserver(new MutationObserver(syncDesktopMode)).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
    syncDesktopMode();
  }
  const notifyBridge = handlers?.cobunDesktopNotify;
  const sendDesktopNotify = (
    kind: "approval" | "completed" | "error" | "clear" | "oauth-connected",
  ) => {
    if (!notifyBridge) return;
    try {
      const res = notifyBridge.postMessage({ kind });
      if (res && typeof (res as Promise<unknown>).catch === "function") {
        (res as Promise<unknown>).catch(() => {});
      }
    } catch {}
  };
  if (notifyBridge) {
    window.addEventListener("cobun:oauth-connected", () => sendDesktopNotify("oauth-connected"));
  }
  const isUnfocused = () =>
    Boolean(document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus()));
  if (notifyBridge && typeof MutationObserver !== "undefined") {
    let wasApprovalHidden = approvalPanel ? approvalPanel.hidden : true;
    if (approvalPanel) {
      trackObserver(
        new MutationObserver(() => {
          const isHidden = approvalPanel.hidden;
          if (wasApprovalHidden && !isHidden && isUnfocused()) {
            sendDesktopNotify("approval");
          }
          wasApprovalHidden = isHidden;
        }),
      ).observe(approvalPanel, { attributes: true, attributeFilter: ["hidden"] });
    }
    const sendButton = document.getElementById("sendButton");
    if (sendButton) {
      let wasBusy = sendButton.classList.contains("is-stop");
      let busySince = wasBusy ? Date.now() : 0;
      trackObserver(
        new MutationObserver(() => {
          const isBusy = sendButton.classList.contains("is-stop");
          if (!wasBusy && isBusy) {
            busySince = Date.now();
          } else if (wasBusy && !isBusy && Date.now() - busySince >= 3000 && isUnfocused()) {
            sendDesktopNotify("completed");
          }
          wasBusy = isBusy;
        }),
      ).observe(sendButton, { attributes: true, attributeFilter: ["class"] });
    }
    window.addEventListener("focus", () => sendDesktopNotify("clear"));
  }

  const dragBridge = handlers?.cobunDesktopWindowDrag;
  const tabScrollers = ".browser-tab-list, .desk-shell-tabs";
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
      "#contextPicker:not([hidden])",
      "#sessionDeleteDialog:not([hidden])",
      "#fullAccessDialog:not([hidden])",
    ].join(", ");
    const blocked = Boolean(document.querySelector?.(blockingSelector));
    const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
    if (!blocked) {
      // The native title bar owns empty space, even when a module fills the window.
      const controls =
        ":is(button, a, summary, input, select, textarea, [role='button'], [role='tab'], .select-trigger, [tabindex]:not([tabindex='-1']))";
      const moduleBars =
        ":is(.desk-bar, .inspector-tabs, .browser-navigation, .browser-tab-bar, .desk-browser-document > .desk-line:first-child, .changes-summary-section > .section-heading)";
      const noDragSelector = [
        `:is(.brand-row, .topbar, .workbench-header) ${controls}`,
        `#workbench.has-desk-rail ${moduleBars} ${controls}`,
        "#workbench.has-desk-rail .browser-address",
        ".desk-expand",
        ".desk-close",
        ".sidebar-resizer",
        ".browser-preview-divider",
        ".runtime-popover",
        ".workspace-location-detail",
        ".select-menu",
      ].join(", ");
      const nodes = document.querySelectorAll(noDragSelector);
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i] as HTMLElement;
        if (
          el.checkVisibility?.({ visibilityProperty: true }) === false
          || el.closest("[hidden], #workbench.has-desk-rail .workbench-header")
        ) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.top >= 56 || rect.bottom <= 0) continue;
        const top = Math.max(0, Math.round(rect.top));
        const bottom = Math.min(56, Math.round(rect.bottom));
        // Offscreen tabs can otherwise cover the neighbouring chat title bar.
        const clip = el.closest(tabScrollers)?.getBoundingClientRect();
        const x = Math.round(clip ? Math.max(clip.left, rect.left) : rect.left);
        const width = clip
          ? Math.round(Math.min(clip.right, rect.right)) - x
          : Math.round(rect.width);
        if (bottom <= top || width <= 0) continue;
        rects.push({ x, y: top, width, height: bottom - top });
      }
    }
    const panel = blocked ? undefined : document.querySelector?.(
      "#workbench:not([hidden]):has(#browserPreviewFocus:enabled)",
    )?.getBoundingClientRect();
    const regions = panel
      ? { blocked, rects, panelLeft: panel.left, panelRight: panel.right }
      : { blocked, rects };
    const signature = JSON.stringify(regions);
    if (signature === lastDragSignature) return;
    lastDragSignature = signature;
    const invalidate = () => {
      if (lastDragSignature === signature) lastDragSignature = "";
    };
    try {
      void Promise.resolve(dragBridge.postMessage(regions)).catch(invalidate);
    } catch {
      invalidate();
    }
  };
  const isDividerResizing = () =>
    Boolean(
      appShell?.classList.contains("is-sidebar-resizing")
        || document.querySelector?.(".workspace-view.is-preview-resizing"),
    );
  const scheduleDragRegionsSync = () => {
    if (!dragBridge || isDividerResizing()) return;
    if (typeof requestAnimationFrame === "function") {
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(syncWindowDragRegions);
    } else {
      syncWindowDragRegions();
    }
  };
  if (dragBridge) {
    window.addEventListener("resize", scheduleDragRegionsSync, { passive: true });
    window.addEventListener("focus", scheduleDragRegionsSync);
    window.addEventListener("pageshow", scheduleDragRegionsSync);
    document.fonts?.addEventListener("loadingdone", scheduleDragRegionsSync);
    window.addEventListener("cobun:workspace-mode-changed", scheduleDragRegionsSync);
    window.addEventListener("cobun:projects-updated", scheduleDragRegionsSync);
    const workbench = document.getElementById("workbench");
    workbench?.addEventListener("cobun:workbench", scheduleDragRegionsSync);
    for (const event of ["focusin", "focusout", "scroll"]) {
      workbench?.addEventListener(event, e => {
        if (
          (e.target as Element)?.closest?.(`.workbench-header, ${tabScrollers}`)
        ) {
          scheduleDragRegionsSync();
        }
      }, { capture: true, passive: true });
    }
    document.addEventListener?.("cobun:surface-change", scheduleDragRegionsSync);
    if (typeof ResizeObserver !== "undefined" && document.body) {
      // Docking moves the title bar controls even when the workbench is hidden.
      // ResizeObserver already runs after layout, so publish before the next paint.
      const ro = trackObserver(new ResizeObserver(() => {
        if (isDividerResizing()) return;
        if (dragRaf) cancelAnimationFrame(dragRaf);
        syncWindowDragRegions();
      }));
      ro.observe(document.body);
      if (workbench) ro.observe(workbench);
      for (const bar of document.querySelectorAll(".brand-row, .topbar, .topbar-actions")) {
        ro.observe(bar);
      }
    }
    if (typeof MutationObserver !== "undefined" && document.body) {
      const streamContainerIds = [
        "messages",
        "messageScroll",
        "changesList",
        "activityList",
        "verificationList",
      ];
      const ignoresDragGeometry = (record: MutationRecord): boolean => {
        const target = record.target;
        if (!target) return false;
        // The pointer highlight never changes the header's hit regions.
        if (
          record.attributeName === "style"
          && (target === resizer || (target as Element).id === "browserPreviewDivider")
        ) return true;
        const element = (target as HTMLElement).closest
          ? (target as HTMLElement)
          : (target.parentElement as HTMLElement | null);
        if (!element || typeof element.closest !== "function") return false;
        for (const id of streamContainerIds) {
          if (element.id === id || element.closest(`#${id}`)) return true;
        }
        return false;
      };
      trackObserver(
        new MutationObserver((records: MutationRecord[]) => {
          if (
            Array.isArray(records) && records.length > 0 && records.every(ignoresDragGeometry)
          ) {
            return;
          }
          scheduleDragRegionsSync();
        }),
      ).observe(document.body, {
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

  window.addEventListener("beforeunload", () => {
    if (dragRaf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    for (const observer of trackedObservers) observer.disconnect();
    trackedObservers.length = 0;
  });

  syncPromotePill();
  syncWorkbenchBadge();
  syncPermissionDanger();

  const snapshotLayout = () => {
    const workbench = document.getElementById("workbench");
    const workspace = workbench?.parentElement as HTMLElement | null;
    const rawPreview = Number.parseFloat(
      workspace?.style?.getPropertyValue("--preview-width") || "",
    );
    const savedPreview = Number.parseFloat(
      document.body?.dataset?.savedPreviewWidth || "",
    );
    let storedPreview = Number.NaN;
    try {
      storedPreview = Number.parseFloat(
        window.localStorage?.getItem("cobun.webui.previewWidth") || "",
      );
    } catch {
      // Ignore restricted storage.
    }
    const previewCandidate = !workbench?.hidden && Number.isFinite(rawPreview)
      ? rawPreview
      : Number.isFinite(storedPreview)
      ? storedPreview
      : savedPreview;
    const validTabs = new Set(["changes", "verification", "run", "browser"]);
    const rawTab = workbench && !workbench.hidden ? workbench.dataset?.tab : undefined;
    const projectToggle = document.getElementById("projectToggle");
    return {
      sidebarWidth: currentWidth,
      ...(Number.isFinite(previewCandidate) && previewCandidate >= 20 && previewCandidate <= 80
        ? { previewWidth: Number(previewCandidate.toFixed(1)) }
        : {}),
      sidebarCollapsed: Boolean(appShell?.classList.contains("sidebar-collapsed")),
      projectExpanded: projectToggle?.getAttribute("aria-expanded") !== "false",
      workbenchTab: rawTab && validTabs.has(rawTab)
        ? (rawTab as "changes" | "verification" | "run" | "browser")
        : null,
    };
  };

  const applyHandoffLayout = (
    setWorkbench?: (
      tab: "changes" | "verification" | "run" | "browser" | null,
      moveFocus?: boolean,
    ) => void,
    setProjectExpanded?: (expanded: boolean) => void,
  ) => {
    const dataset = document.body?.dataset;
    if (!dataset) return;
    if (dataset.handoffSidebarCollapsed === "true" || dataset.handoffSidebarCollapsed === "false") {
      const collapsed = dataset.handoffSidebarCollapsed === "true";
      appShell?.classList.toggle("sidebar-collapsed", collapsed);
      try {
        window.localStorage?.setItem("cobun.webui.sidebar", collapsed ? "collapsed" : "expanded");
      } catch {
        // Ignore restricted storage.
      }
      delete dataset.handoffSidebarCollapsed;
    }
    if (dataset.handoffProjectExpanded === "true" || dataset.handoffProjectExpanded === "false") {
      setProjectExpanded?.(dataset.handoffProjectExpanded === "true");
      delete dataset.handoffProjectExpanded;
    }
    const tab = dataset.handoffWorkbenchTab;
    if (tab) {
      delete dataset.handoffWorkbenchTab;
      if (
        dataset.mode === "task"
        && (tab === "changes" || tab === "verification" || tab === "run" || tab === "browser")
      ) {
        setWorkbench?.(tab, false);
      }
    }
  };

  return {
    applySidebarWidth,
    snapshotLayout,
    applyHandoffLayout,
    syncPromotePill,
    syncWorkbenchBadge,
    syncPermissionDanger,
    syncWindowDragRegions,
  };
}

export const WEB_UI_CLIENT_DESKTOP_POLISH_SCRIPT =
  `  const initDesktopPolish = () => (${createDesktopPolishController.toString()})({
    bindWorkspaceDivider,
    readWidth: () => document.body?.dataset?.savedSidebarWidth || readLocalStorage('cobun.webui.sidebarWidth', ''),
    saveWidth: (value) => {
      writeLocalStorage('cobun.webui.sidebarWidth', value);
      const w = Math.round(Number(value));
      if (Number.isFinite(w) && w >= 196 && w <= 320 && state.ready) {
        void api('changeProject', { json: { action: 'layout', sidebarWidth: w } }).catch(() => {});
      }
    },
    dropProjectFolder: trigger => pickProjectFolder(trigger, false, 'drop'),
    promoteChat: trigger => {
      const sessionId = state.status?.session?.activeId;
      const path = state.status?.defaultTaskPath;
      if (document.body.dataset.mode !== 'chat' || !sessionId || !path) {
        showToast(copy.projectSwitchFailed, 'error');
        return;
      }
      if (state.status?.session?.draft) {
        void launchProject(path, trigger, true, false, { newSession: true, moveDraft: true });
        return;
      }
      void launchProject(path, trigger, true, false, { move: { sessionId, draft: readComposer().value } });
    },
    toggleNavigation,
    toggleTaskDetails,
  });\n`;
