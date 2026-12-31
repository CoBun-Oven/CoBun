import type { bindWorkspaceDivider } from "./WebUiDivider.js";

/** Dependencies injected into the client desktop polish controller. */
export interface DesktopNotificationContext {
  sessionId: string;
  projectPath: string;
  title: string;
  runningCount: number;
  approvalCount: number;
  outcomes?: Array<{ path: string; sessionId: string; turnId: string; outcome: string }>;
  targets: Array<
    { turnId?: string; sessionId: string; projectPath: string; label: string; approval?: boolean }
  >;
}

export interface DesktopPolishDeps {
  bindWorkspaceDivider: typeof bindWorkspaceDivider;
  readWidth: () => string;
  saveWidth: (value: string) => void;
  dropProjectFolder: (trigger: HTMLElement) => void;
  promoteChat: (trigger: HTMLElement) => void;
  toggleNavigation: () => void;
  toggleTaskDetails: () => void;
  readNotificationContext?: () => DesktopNotificationContext;
  activateNotificationTarget?: (target: { sessionId?: string; projectPath?: string }) => void;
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
      } else if (command === "toggle-browser-profile") {
        window.dispatchEvent(new Event("cobun:browser-toggle-profile"));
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
  let lastDesktopStatusSignature = "";
  const buildStatusPayload = () => {
    const ctx = deps.readNotificationContext?.();
    if (!ctx) return {};
    return {
      runningCount: ctx.runningCount,
      approvalCount: ctx.approvalCount,
      targets: ctx.targets,
      sessionId: ctx.sessionId,
      projectPath: ctx.projectPath,
    };
  };
  const sendDesktopNotify = (
    kind: "approval" | "completed" | "error" | "clear" | "status" | "oauth-connected",
    extra?: Record<string, unknown>,
  ) => {
    if (!notifyBridge) return;
    const payload = kind === "oauth-connected" || kind === "clear"
      ? { kind }
      : { kind, ...buildStatusPayload(), ...extra };
    try {
      const res = notifyBridge.postMessage(payload);
      if (res && typeof (res as Promise<unknown>).catch === "function") {
        (res as Promise<unknown>).catch(() => {});
      }
    } catch {}
  };
  const isUnfocused = () =>
    Boolean(document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus()));
  const trackedBgRuns = new Map<
    string,
    {
      sessionId: string;
      projectPath: string;
      label: string;
      turnId?: string;
      approval: boolean;
      seenAt: number;
    }
  >();
  const syncDesktopBackgroundStatus = () => {
    if (!notifyBridge || !deps.readNotificationContext) return;
    const ctx = deps.readNotificationContext();
    const now = Date.now();
    const currentBgIds = new Set<string>();
    const active = JSON.stringify([ctx.projectPath, ctx.sessionId]);
    for (const target of ctx.targets) {
      const key = JSON.stringify([target.projectPath, target.sessionId]);
      if (!target.sessionId || key === active) continue;
      currentBgIds.add(key);
      const existing = trackedBgRuns.get(key);
      const prev = existing?.turnId === target.turnId ? existing : undefined;
      const needsApproval = Boolean(target.approval);
      if (needsApproval && !prev?.approval && isUnfocused()) {
        sendDesktopNotify("approval", {
          sessionId: target.sessionId,
          projectPath: target.projectPath,
          body: target.label,
        });
      }
      trackedBgRuns.set(key, {
        sessionId: target.sessionId,
        projectPath: target.projectPath,
        label: target.label,
        turnId: target.turnId,
        approval: needsApproval,
        seenAt: prev?.seenAt ?? now,
      });
    }
    for (const [key, prev] of trackedBgRuns) {
      if (currentBgIds.has(key)) continue;
      trackedBgRuns.delete(key);
      const receipt = prev.turnId && ctx.outcomes?.find(item =>
        item.turnId === prev.turnId
        && item.sessionId === prev.sessionId && item.path === prev.projectPath
      );
      if (!receipt || key === active || !isUnfocused()) continue;
      const failed = receipt.outcome === "failed" || receipt.outcome === "interrupted";
      if (failed || (receipt.outcome === "completed" && now - prev.seenAt >= 3000)) {
        sendDesktopNotify(failed ? "error" : "completed", {
          sessionId: prev.sessionId,
          projectPath: prev.projectPath,
          body: prev.label,
        });
      }
    }
    const sig = JSON.stringify([ctx.runningCount, ctx.approvalCount, ctx.targets]);
    if (sig === lastDesktopStatusSignature) return;
    lastDesktopStatusSignature = sig;
    sendDesktopNotify("status");
  };
  if (notifyBridge) {
    window.addEventListener("cobun:oauth-connected", () => sendDesktopNotify("oauth-connected"));
    window.addEventListener("cobun:desktop-status-sync", syncDesktopBackgroundStatus);
  }
  window.addEventListener("cobun:notification-activate", (event: Event) => {
    const detail = (event as CustomEvent<{ sessionId?: string; projectPath?: string }>).detail;
    if (!detail) return;
    deps.activateNotificationTarget?.(detail);
  });
  if (notifyBridge && typeof MutationObserver !== "undefined") {
    let wasApprovalHidden = approvalPanel ? approvalPanel.hidden : true;
    if (approvalPanel) {
      trackObserver(
        new MutationObserver(() => {
          const isHidden = approvalPanel.hidden;
          syncDesktopBackgroundStatus();
          if (wasApprovalHidden && !isHidden && isUnfocused()) {
            const ctx = deps.readNotificationContext?.();
            sendDesktopNotify("approval", ctx?.title ? { body: ctx.title } : undefined);
          }
          wasApprovalHidden = isHidden;
        }),
      ).observe(approvalPanel, { attributes: true, attributeFilter: ["hidden"] });
    }
    const sendButton = document.getElementById("sendButton");
    let busySince = sendButton?.classList.contains("is-stop") ? Date.now() : 0;

    window.addEventListener("cobun:turn-done", (event: Event) => {
      const status = (event as CustomEvent<{ status?: string }>).detail?.status;
      const elapsed = busySince > 0 ? Date.now() - busySince : 0;
      busySince = 0;
      if (!isUnfocused()) return;
      const ctx = deps.readNotificationContext?.();
      const extra = ctx?.title ? { body: ctx.title } : undefined;
      if (status === "failed" || status === "interrupted") {
        sendDesktopNotify("error", extra);
      } else if (status === "completed" && elapsed >= 3000) {
        sendDesktopNotify("completed", extra);
      }
    });
    if (sendButton) {
      let wasBusy = sendButton.classList.contains("is-stop");
      trackObserver(
        new MutationObserver(() => {
          const isBusy = sendButton.classList.contains("is-stop");
          syncDesktopBackgroundStatus();
          if (!wasBusy && isBusy) busySince = Date.now();
          else if (!isBusy) busySince = 0;
          wasBusy = isBusy;
        }),
      ).observe(sendButton, { attributes: true, attributeFilter: ["class"] });
    }
    window.addEventListener("focus", () => {
      sendDesktopNotify("clear");
      syncDesktopBackgroundStatus();
    });
    syncDesktopBackgroundStatus();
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

  const SEG_SELECTOR =
    ".settings-row .settings-segmented, .settings-capabilities .segmented, #workbench .workbench-run .inspector-tabs-track";
  let segRaf = 0;
  const syncSlidingSegments = () => {
    segRaf = 0;
    if (typeof document.querySelectorAll !== "function") return;
    const groups = document.querySelectorAll<HTMLElement>(SEG_SELECTOR);
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      if (!group || typeof group.querySelector !== "function" || !group.dataset || !group.style) {
        continue;
      }
      if (group.offsetWidth <= 0 || group.offsetHeight <= 0) {
        delete group.dataset.segAnimate;
        continue;
      }
      const active = group.querySelector<HTMLElement>(
        ':scope > button[aria-pressed="true"], :scope > button.is-active',
      );
      if (!active || active.offsetWidth <= 0) continue;
      const wasAnimate = group.dataset.segAnimate === "true";
      const nextX = `${active.offsetLeft}px`;
      const nextY = `${active.offsetTop}px`;
      const nextW = `${active.offsetWidth}px`;
      const nextH = `${active.offsetHeight}px`;
      const changed = group.style.getPropertyValue("--seg-x") !== nextX
        || group.style.getPropertyValue("--seg-y") !== nextY
        || group.style.getPropertyValue("--seg-w") !== nextW
        || group.style.getPropertyValue("--seg-h") !== nextH;
      if (changed) {
        group.style.setProperty("--seg-x", nextX);
        group.style.setProperty("--seg-y", nextY);
        group.style.setProperty("--seg-w", nextW);
        group.style.setProperty("--seg-h", nextH);
      }
      group.dataset.segReady = "true";
      if (!wasAnimate && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (group.isConnected && group.offsetWidth > 0) group.dataset.segAnimate = "true";
        });
      }
    }
  };
  const scheduleSlidingSegments = () => {
    if (typeof requestAnimationFrame === "function") {
      if (segRaf) return;
      segRaf = requestAnimationFrame(syncSlidingSegments);
    } else {
      syncSlidingSegments();
    }
  };
  if (typeof MutationObserver !== "undefined" && document.body) {
    new MutationObserver(scheduleSlidingSegments).observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-pressed", "aria-selected", "class", "hidden"],
    });
  }
  window.addEventListener?.("resize", scheduleSlidingSegments, { passive: true });
  scheduleSlidingSegments();

  // Global two-finger horizontal swipe-back with live frosted back-orb, subtle pull & directional return.
  type SwipeBackTarget = {
    anchor: HTMLElement;
    pullEl: HTMLElement;
    returnEl: HTMLElement;
    execute: () => boolean;
  };
  const readSwipePref = () => {
    const mode = document.documentElement?.dataset?.outputBackSwipe;
    return mode === "left" || mode === "right" ? mode : "system";
  };
  const matchesSwipeDirection = (physical?: string, systemBack?: boolean) => {
    const pref = readSwipePref();
    return pref === "system" ? Boolean(systemBack) : physical === pref;
  };
  const canScrollX = (start: Element | null, scrollDeltaX: number) => {
    let el: Element | null = start;
    while (el && el !== document.body && el !== document.documentElement) {
      if (el.tagName === "INPUT" && (el as HTMLInputElement).type === "range") return true;
      if (el.scrollWidth > el.clientWidth + 2) {
        const isInput = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
        const ov = typeof getComputedStyle === "function" ? getComputedStyle(el).overflowX : "auto";
        if (isInput || ov === "auto" || ov === "scroll") {
          if (scrollDeltaX < 0 && el.scrollLeft > 2) return true;
          if (scrollDeltaX > 0 && el.scrollLeft < el.scrollWidth - el.clientWidth - 2) return true;
        }
      }
      el = el.parentElement;
    }
    return false;
  };
  const isPointInside = (el: Element | null, x: number, y: number, hit: Element | null) => {
    if (!el) return false;
    if (hit && typeof el.contains === "function") return el.contains(hit);
    if (x >= 0 && y >= 0 && typeof el.getBoundingClientRect === "function") {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0
        && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    }
    return false;
  };
  const isButtonReady = (el: HTMLElement | null | undefined): el is HTMLElement =>
    Boolean(el && !el.hidden && !(el as HTMLButtonElement).disabled);
  const closeDetailsSubview = (details: HTMLDetailsElement) => {
    const nested = typeof details.querySelector === "function"
      ? details.querySelector<HTMLDetailsElement>("details[open]")
      : null;
    if (nested) {
      nested.open = false;
      if (typeof nested.querySelector === "function") {
        nested.querySelector<HTMLElement>(":scope > summary")?.focus?.({ preventScroll: true });
      }
      return true;
    }
    details.open = false;
    if (
      typeof details.contains === "function"
      && document.activeElement
      && details.contains(document.activeElement)
      && typeof details.querySelector === "function"
    ) {
      details.querySelector<HTMLElement>(":scope > summary")?.focus?.({ preventScroll: true });
    }
    return true;
  };
  const resolveSwipeBackTarget = (
    hit: Element | null,
    x: number,
    y: number,
    scrollDeltaX: number,
    mode: "probe" | "commit",
  ): SwipeBackTarget | null => {
    if (document.fullscreenElement || canScrollX(hit, scrollDeltaX)) return null;

    const providerEditor = document.getElementById("providerEditor") as HTMLDialogElement | null;
    if (providerEditor?.open) {
      const modelsBack = document.getElementById("providerModelsBack");
      if (isButtonReady(modelsBack)) {
        return {
          anchor: providerEditor,
          pullEl: providerEditor,
          returnEl: providerEditor,
          execute: () => {
            modelsBack.click();
            return true;
          },
        };
      }
      const authBack = document.getElementById("providerAuthBack");
      if (isButtonReady(authBack)) {
        return {
          anchor: providerEditor,
          pullEl: providerEditor,
          returnEl: document.getElementById("providerPicker") ?? providerEditor,
          execute: () => {
            authBack.click();
            return true;
          },
        };
      }
      return null;
    }

    const query = typeof document.querySelector === "function"
      ? document.querySelector.bind(document)
      : null;
    if (
      query?.(
        "#modelPicker[open], dialog[open], #commandPalette:not([hidden]), #sessionDeleteDialog:not([hidden]), #fullAccessDialog:not([hidden]), #inspector[aria-hidden='false']",
      )
    ) {
      return null;
    }
    const inspector = document.getElementById("inspector");
    if (inspector && inspector.getAttribute?.("aria-hidden") === "false") return null;
    const palette = document.getElementById("commandPalette");
    if (palette && !palette.hidden && palette.getAttribute?.("aria-hidden") === "false") {
      return null;
    }

    const workbench = document.getElementById("workbench");
    if (!workbench || workbench.hidden) return null;
    const sidebar = document.getElementById("sidebar");
    if (sidebar && !sidebar.hidden && isPointInside(sidebar, x, y, hit)) return null;

    const artifactsPanel = document.getElementById("artifactsPanel");
    if (artifactsPanel && !artifactsPanel.hidden) {
      const canArtifactBack = typeof artifactsPanel.querySelector === "function"
        ? Boolean(artifactsPanel.querySelector('[data-can-swipe-back="true"]'))
        : false;
      if (mode === "probe" ? canArtifactBack : true) {
        return {
          anchor: workbench,
          pullEl: artifactsPanel,
          returnEl: artifactsPanel,
          execute: () => {
            if (typeof window.dispatchEvent !== "function" || typeof CustomEvent !== "function") {
              return false;
            }
            const swipeEvent = new CustomEvent("cobun:swipe-back", {
              cancelable: true,
              detail: { target: hit, x, y, scrollDeltaX },
            });
            window.dispatchEvent(swipeEvent);
            return swipeEvent.defaultPrevented;
          },
        };
      }
    }

    const runPanel = document.getElementById("runPanel");
    const runContent = document.getElementById("runContent");
    const tasksPanel = document.getElementById("tasksPanel");
    if (runPanel && !runPanel.hidden && (!tasksPanel || !tasksPanel.hidden)) {
      const comparePanel = document.getElementById("comparePanel") as HTMLDetailsElement | null;
      if (comparePanel?.open) {
        const hasNested = typeof comparePanel.querySelector === "function"
          && Boolean(comparePanel.querySelector("details[open]"));
        return {
          anchor: workbench,
          pullEl: runContent ?? comparePanel,
          returnEl: hasNested ? comparePanel : (tasksPanel ?? runPanel),
          execute: () => closeDetailsSubview(comparePanel),
        };
      }
      const inspectionPanel = document.getElementById(
        "inspectionPanel",
      ) as HTMLDetailsElement | null;
      if (inspectionPanel?.open) {
        const cancelConfirm = typeof inspectionPanel.querySelector === "function"
          ? inspectionPanel.querySelector<HTMLElement>("[data-cancel-confirm]")
          : null;
        if (isButtonReady(cancelConfirm)) {
          return {
            anchor: workbench,
            pullEl: runContent ?? inspectionPanel,
            returnEl: inspectionPanel,
            execute: () => {
              cancelConfirm.click();
              return true;
            },
          };
        }
        const inspectionForm = document.getElementById("inspectionForm");
        const inspectionCancel = document.getElementById("inspectionCancel");
        if (inspectionForm && !inspectionForm.hidden && isButtonReady(inspectionCancel)) {
          return {
            anchor: workbench,
            pullEl: runContent ?? inspectionForm,
            returnEl: inspectionPanel,
            execute: () => {
              inspectionCancel.click();
              return true;
            },
          };
        }
        const hasNested = typeof inspectionPanel.querySelector === "function"
          && Boolean(inspectionPanel.querySelector("details[open]"));
        return {
          anchor: workbench,
          pullEl: runContent ?? inspectionPanel,
          returnEl: hasNested ? inspectionPanel : (tasksPanel ?? runPanel),
          execute: () => closeDetailsSubview(inspectionPanel),
        };
      }
    }

    const filesPanel = document.getElementById("filesPanel");
    if (filesPanel && !filesPanel.hidden && typeof filesPanel.querySelector === "function") {
      const fileBack = filesPanel.querySelector<HTMLElement>('button[data-desk-back="true"]');
      if (isButtonReady(fileBack)) {
        return {
          anchor: workbench,
          pullEl: filesPanel,
          returnEl: filesPanel,
          execute: () => {
            fileBack.click();
            return true;
          },
        };
      }
    }

    const changesPanel = document.getElementById("changesPanel");
    const approvalDiff = document.getElementById("approvalDiffDetail");
    const returnToApproval = document.getElementById("returnToApproval");
    if (
      changesPanel && !changesPanel.hidden && approvalDiff && !approvalDiff.hidden
      && isButtonReady(returnToApproval)
    ) {
      return {
        anchor: workbench,
        pullEl: approvalDiff,
        returnEl: changesPanel,
        execute: () => {
          returnToApproval.click();
          return true;
        },
      };
    }

    const browserPanel = document.getElementById("browserPreviewPanel");
    if (browserPanel && !browserPanel.hidden) {
      const docSheet = typeof browserPanel.querySelector === "function"
        ? browserPanel.querySelector<HTMLElement>(".desk-browser-document")
        : null;
      const docBack = typeof browserPanel.querySelector === "function"
        ? browserPanel.querySelector<HTMLElement>(
          '.desk-browser-document button[data-desk-back="true"]',
        )
        : null;
      if (isButtonReady(docBack)) {
        return {
          anchor: workbench,
          pullEl: docSheet ?? browserPanel,
          returnEl: workbench,
          execute: () => {
            docBack.click();
            return true;
          },
        };
      }
      const browserBack = document.getElementById("browserBack");
      if (((x < 0 && y < 0) || isPointInside(workbench, x, y, hit)) && isButtonReady(browserBack)) {
        return {
          anchor: workbench,
          pullEl: browserPanel,
          returnEl: browserPanel,
          execute: () => {
            browserBack.click();
            return true;
          },
        };
      }
    }

    return null;
  };

  const postDesktopHaptic = (style: "alignment" | "level" | "generic" = "alignment") => {
    const handler = (
      window as unknown as {
        webkit?: {
          messageHandlers?: {
            cobunDesktopHaptic?: { postMessage: (msg: unknown) => Promise<unknown> };
          };
        };
      }
    ).webkit?.messageHandlers?.cobunDesktopHaptic;
    if (handler && typeof handler.postMessage === "function") {
      void Promise.resolve(handler.postMessage({ style })).catch(() => {});
    }
  };

  let swipeReturnTimer = 0;
  let swipeReboundTimer = 0;
  let swipeStaleTimer = 0;
  let swipeRaf = 0;
  let swipeReturnEl: HTMLElement | null = null;
  let swipeReboundEl: HTMLElement | null = null;
  let swipeReboundAnim: Animation | null = null;
  const setWorkbenchPeeling = (peeling: boolean) => {
    document.getElementById("workbench")?.classList?.toggle("is-swipe-peeling", peeling);
  };
  const cancelSwipeRaf = () => {
    if (swipeRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(swipeRaf);
    swipeRaf = 0;
  };
  const clearPullStyle = (el: HTMLElement | null, reboundFromPx = 0) => {
    cancelSwipeRaf();
    if (!el) {
      setWorkbenchPeeling(false);
      return;
    }
    el.classList?.remove("is-swipe-dragging", "is-swipe-armed");
    el.style?.removeProperty?.("--swipe-pull");
    el.style?.removeProperty?.("--swipe-shadow");
    if (swipeReboundAnim) {
      swipeReboundAnim.cancel();
      swipeReboundAnim = null;
    }
    if (reboundFromPx > 0.5 && el.classList) {
      if (swipeReboundEl && swipeReboundEl !== el) {
        swipeReboundEl.classList?.remove("is-swipe-rebound");
      }
      if (swipeReboundTimer && typeof clearTimeout === "function") clearTimeout(swipeReboundTimer);
      swipeReboundEl = el;
      el.classList.add("is-swipe-rebound");
      const finishRebound = () => {
        el.classList?.remove("is-swipe-rebound");
        if (swipeReboundEl === el) swipeReboundEl = null;
        swipeReboundAnim = null;
        if (!activeSwipe) setWorkbenchPeeling(false);
      };
      if (typeof el.animate === "function") {
        swipeReboundAnim = el.animate(
          [
            { transform: `translate3d(${reboundFromPx.toFixed(1)}px, 0, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          { duration: 250, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
        swipeReboundAnim.onfinish = finishRebound;
        swipeReboundAnim.oncancel = finishRebound;
      } else if (typeof setTimeout === "function") {
        swipeReboundTimer = setTimeout(finishRebound, 250) as unknown as number;
      }
    } else {
      el.classList?.remove("is-swipe-rebound");
      if (!activeSwipe) setWorkbenchPeeling(false);
    }
  };
  const playSwipeReturnMotion = (el: HTMLElement | null) => {
    if (!el || !el.classList) return;
    if (swipeReturnEl) swipeReturnEl.classList?.remove("is-swipe-returning");
    if (swipeReturnTimer && typeof clearTimeout === "function") clearTimeout(swipeReturnTimer);
    swipeReturnEl = el;
    el.classList.remove("is-swipe-returning");
    void el.offsetWidth;
    el.classList.add("is-swipe-returning");
    if (typeof setTimeout === "function") {
      swipeReturnTimer = setTimeout(() => {
        el.classList?.remove("is-swipe-returning");
        if (swipeReturnEl === el) swipeReturnEl = null;
      }, 280) as unknown as number;
    }
  };

  let activeSwipe: {
    target: SwipeBackTarget;
    armed: boolean;
    targetPx: number;
    renderPx: number;
  } | null = null;
  let swipeGestureLocked = false;

  const computePeelPx = (distance: number, progress: number) => {
    const raw = Number.isFinite(distance) && distance >= 0 ? distance : Math.max(0, progress) * 28;
    // Direct 0.85x tracking near origin (zero jump), transitioning smoothly into soft rubber-band past 48pt.
    if (raw <= 48) return raw * 0.85;
    return 40.8 + 52 * Math.tanh((raw - 48) / 88);
  };
  const paintSwipeFrame = () => {
    swipeRaf = 0;
    const live = activeSwipe;
    if (!live) return;
    const diff = live.targetPx - live.renderPx;
    live.renderPx = Math.abs(diff) < 0.35 ? live.targetPx : live.renderPx + diff * 0.45;
    const shadowAlpha = Math.min(0.11, 0.03 + (live.renderPx / 88) * 0.08);
    const el = live.target.pullEl;
    if (el.classList && el.style) {
      el.classList.remove("is-swipe-rebound");
      el.classList.add("is-swipe-dragging");
      el.classList.toggle("is-swipe-armed", live.armed);
      el.style.setProperty("--swipe-pull", `${live.renderPx.toFixed(1)}px`);
      el.style.setProperty("--swipe-shadow", shadowAlpha.toFixed(3));
    }
    if (
      Math.abs(live.targetPx - live.renderPx) >= 0.35 && typeof requestAnimationFrame === "function"
    ) {
      swipeRaf = requestAnimationFrame(paintSwipeFrame);
    }
  };
  const scheduleSwipeFrame = () => {
    if (typeof requestAnimationFrame === "function") {
      if (!swipeRaf) swipeRaf = requestAnimationFrame(paintSwipeFrame);
    } else {
      paintSwipeFrame();
    }
  };

  const clearSwipeStaleTimer = () => {
    if (swipeStaleTimer && typeof clearTimeout === "function") clearTimeout(swipeStaleTimer);
    swipeStaleTimer = 0;
  };
  const cancelActiveSwipe = () => {
    clearSwipeStaleTimer();
    swipeGestureLocked = false;
    if (!activeSwipe) return;
    const { target, renderPx, targetPx } = activeSwipe;
    activeSwipe = null;
    clearPullStyle(target.pullEl, Math.max(renderPx, targetPx));
  };
  const armSwipeStaleTimer = () => {
    clearSwipeStaleTimer();
    if (typeof setTimeout === "function") {
      swipeStaleTimer = setTimeout(cancelActiveSwipe, 1400) as unknown as number;
    }
  };

  const renderLiveSwipe = (
    live: NonNullable<typeof activeSwipe>,
    distance: number,
    progress: number,
    armed: boolean,
  ) => {
    setWorkbenchPeeling(live.target.anchor === document.getElementById("workbench"));
    live.armed = armed;
    live.targetPx = computePeelPx(distance, progress);
    if (swipeReboundAnim) {
      swipeReboundAnim.cancel();
      swipeReboundAnim = null;
    }
    // Paint immediately on first touch or synchronous test environments, then smooth via rAF.
    if (live.renderPx === 0 || typeof requestAnimationFrame !== "function") {
      paintSwipeFrame();
    } else {
      scheduleSwipeFrame();
    }
  };

  const commitSwipeFeedback = (target: SwipeBackTarget, wasArmed: boolean) => {
    if (!wasArmed) postDesktopHaptic("alignment");
    playSwipeReturnMotion(target.returnEl);
  };

  const handleSwipeProgress = (detail: {
    phase?: string;
    physical?: string;
    systemBack?: boolean;
    distance?: number;
    progress?: number;
    armed?: boolean;
    x?: number;
    y?: number;
  }) => {
    const phase = detail.phase;
    if (phase === "cancel") {
      cancelActiveSwipe();
      return;
    }
    if (phase === "commit") {
      clearSwipeStaleTimer();
      swipeGestureLocked = false;
      return;
    }
    if (phase !== "move") return;
    if (!matchesSwipeDirection(detail.physical, detail.systemBack)) {
      cancelActiveSwipe();
      return;
    }
    const x = typeof detail.x === "number" ? detail.x : -1;
    const y = typeof detail.y === "number" ? detail.y : -1;
    const scrollDeltaX = detail.systemBack ? -1 : 1;
    if (!activeSwipe) {
      if (swipeGestureLocked) return;
      const hit = x >= 0 && y >= 0 && typeof document.elementFromPoint === "function"
        ? document.elementFromPoint(x, y)
        : null;
      const target = resolveSwipeBackTarget(hit, x, y, scrollDeltaX, "probe");
      if (!target) {
        swipeGestureLocked = true;
        return;
      }
      activeSwipe = { target, armed: false, targetPx: 0, renderPx: 0 };
    }
    armSwipeStaleTimer();
    const armed = Boolean(detail.armed);
    if (armed && !activeSwipe.armed) {
      postDesktopHaptic("alignment");
    }
    renderLiveSwipe(
      activeSwipe,
      typeof detail.distance === "number" ? detail.distance : Number.NaN,
      detail.progress ?? 0,
      armed,
    );
  };

  const executeSwipeCommit = (
    hit: Element | null,
    x: number,
    y: number,
    scrollDeltaX: number,
  ) => {
    clearSwipeStaleTimer();
    const live = activeSwipe;
    activeSwipe = null;
    swipeGestureLocked = false;
    if (live) clearPullStyle(live.target.pullEl, 0);
    const target = live?.target ?? resolveSwipeBackTarget(hit, x, y, scrollDeltaX, "commit");
    if (!target) return false;
    const executed = target.execute();
    if (executed) commitSwipeFeedback(target, Boolean(live?.armed));
    return executed;
  };

  window.addEventListener?.("blur", cancelActiveSwipe);
  window.addEventListener?.("pointerdown", cancelActiveSwipe, { passive: true });
  window.addEventListener?.("keydown", cancelActiveSwipe, { passive: true });

  const hasNativeTrackpad = Boolean(
    (window as unknown as { webkit?: { messageHandlers?: { cobunDeskRail?: unknown } } })
      .webkit?.messageHandlers?.cobunDeskRail,
  );
  window.addEventListener?.("cobun:trackpad-swipe-progress", event => {
    const detail = (event as CustomEvent<{
      phase?: string;
      physical?: string;
      systemBack?: boolean;
      distance?: number;
      progress?: number;
      armed?: boolean;
      x?: number;
      y?: number;
    }>).detail;
    if (detail) handleSwipeProgress(detail);
  });
  window.addEventListener?.("cobun:trackpad-swipe", event => {
    const detail = (event as CustomEvent<{
      physical?: string;
      systemBack?: boolean;
      x?: number;
      y?: number;
    }>).detail;
    if (!detail) return;
    if (!matchesSwipeDirection(detail.physical, detail.systemBack)) {
      cancelActiveSwipe();
      return;
    }
    const x = typeof detail.x === "number" ? detail.x : -1;
    const y = typeof detail.y === "number" ? detail.y : -1;
    const hit = x >= 0 && y >= 0 && typeof document.elementFromPoint === "function"
      ? document.elementFromPoint(x, y)
      : null;
    executeSwipeCommit(hit, x, y, detail.systemBack ? -1 : 1);
  });
  let swipeWheelSumX = 0;
  let swipeWheelSumY = 0;
  let swipeWheelFired = false;
  let swipeWheelLocked = false;
  let swipeWheelReset = 0;
  const resetSwipeWheel = () => {
    if (!swipeWheelFired && activeSwipe) cancelActiveSwipe();
    swipeGestureLocked = false;
    swipeWheelSumX = 0;
    swipeWheelSumY = 0;
    swipeWheelFired = false;
    swipeWheelLocked = false;
    swipeWheelReset = 0;
  };
  window.addEventListener?.("wheel", event => {
    const e = event as WheelEvent;
    if (hasNativeTrackpad || e.ctrlKey) return;
    if (swipeWheelReset && typeof clearTimeout === "function") clearTimeout(swipeWheelReset);
    if (typeof setTimeout === "function") {
      swipeWheelReset = setTimeout(resetSwipeWheel, 160) as unknown as number;
    }
    if (swipeWheelSumX && e.deltaX && Math.sign(swipeWheelSumX) !== Math.sign(e.deltaX)) {
      if (activeSwipe) cancelActiveSwipe();
      swipeGestureLocked = false;
      swipeWheelSumX = 0;
      swipeWheelSumY = 0;
      swipeWheelFired = false;
      swipeWheelLocked = false;
    }
    swipeWheelSumX += e.deltaX;
    swipeWheelSumY += e.deltaY;
    if (swipeWheelFired || swipeWheelLocked) return;
    const ax = Math.abs(swipeWheelSumX);
    const ay = Math.abs(swipeWheelSumY);
    if (ay > 16 && ay >= ax * 0.9) {
      swipeWheelLocked = true;
      cancelActiveSwipe();
      return;
    }
    const pref = readSwipePref();
    const matched = pref === "system"
      ? swipeWheelSumX < 0
      : pref === "left"
      ? swipeWheelSumX < 0
      : swipeWheelSumX > 0;
    if (!matched) return;
    const hit = typeof Element !== "undefined" && e.target instanceof Element ? e.target : null;
    const wx = e.clientX ?? -1;
    const wy = e.clientY ?? -1;
    if (ax >= 6 && ax >= ay * 1.45 && ax < 48) {
      if (!activeSwipe && !swipeGestureLocked) {
        const target = resolveSwipeBackTarget(hit, wx, wy, swipeWheelSumX, "probe");
        if (target) activeSwipe = { target, armed: false, targetPx: 0, renderPx: 0 };
        else swipeGestureLocked = true;
      }
      if (activeSwipe) {
        renderLiveSwipe(activeSwipe, ax - 6, (ax - 6) / 42, false);
      }
      return;
    }
    if (ax < 48 || ax < ay * 1.8) return;
    swipeWheelFired = true;
    executeSwipeCommit(hit, wx, wy, swipeWheelSumX);
  }, { passive: true });

  return {
    applySidebarWidth,
    snapshotLayout,
    applyHandoffLayout,
    syncPromotePill,
    syncWorkbenchBadge,
    syncPermissionDanger,
    syncWindowDragRegions,
    syncDesktopBackgroundStatus,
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
    readNotificationContext: () => {
      const status = state.status;
      const activeSessionId = status?.session?.activeId || '';
      const activePath = status?.workspace || '';
      const activeChat = Array.isArray(status?.session?.recent)
        ? status.session.recent.find(item => item.active)
        : undefined;
      const activeTitle = (activeChat?.title || byId('workspaceName')?.textContent || '').trim();
      const projLabel = activePath && !isDefaultTask(activePath) ? workspaceName(activePath) : '';
      const displayTitle = [projLabel, activeTitle || copy.untitledTask].filter(Boolean).join(' · ');
      const sendBtn = document.getElementById('sendButton');
      const localRunning = Boolean(state.busy || sendBtn?.classList.contains('is-stop'));
      const sameProject = run => !run.path || projectPathKey(run.path) === projectPathKey(activePath);
      const bgRuns = (status?.backgroundRuns || []).filter(run => run?.sessionId && (run.sessionId !== activeSessionId || !sameProject(run)));
      const bgSessions = Array.isArray(status?.backgroundSessions) ? status.backgroundSessions : [];
      const otherRunningCount = Array.isArray(status?.backgroundRuns) ? bgRuns.length : bgSessions.filter(id => id !== activeSessionId).length;
      const runningCount = (localRunning ? 1 : 0) + otherRunningCount;
      const approvalPanelEl = document.getElementById('approvalPanel');
      const localApproval = Boolean(state.pendingApproval || (approvalPanelEl && !approvalPanelEl.hidden));
      const bgApprovals = bgRuns.filter(run => run.approval).length;
      const approvalCount = (localApproval ? 1 : 0) + bgApprovals;
      const approvalPrefix = stageCopy('Approval · ', '待审批 · ', '待審批 · ');
      const targets = [];
      if (localRunning || localApproval) {
        const baseLabel = displayTitle || 'CoBun';
        targets.push({
          sessionId: activeSessionId,
          projectPath: activePath,
          label: localApproval ? approvalPrefix + baseLabel : baseLabel,
          ...(localApproval ? { approval: true } : {}),
        });
      }
      const projects = Array.isArray(status?.projects) ? status.projects : [];
      const standalone = status?.standaloneChats?.recent || [];
      for (const run of bgRuns) {
        const matchedProj = projects.find(p => projectPathKey(p.path || '') === projectPathKey(run.path || ''));
        const matchedChat = (matchedProj?.recentChats || []).find(c => c.id === run.sessionId)
          || (isDefaultTask(run.path) && standalone.find(c => c.id === run.sessionId))
          || (sameProject(run) && (status?.session?.recent || []).find(c => c.id === run.sessionId));
        const pName = matchedProj?.name || (run.path && !isDefaultTask(run.path) ? workspaceName(run.path) : '');
        const cTitle = matchedChat?.title || copy.running;
        const baseLabel = [pName, cTitle].filter(Boolean).join(' · ') || 'CoBun';
        const needsApproval = Boolean(run.approval);
        targets.push({
          turnId: run.turnId,
          sessionId: run.sessionId,
          projectPath: run.path || '',
          label: needsApproval ? approvalPrefix + baseLabel : baseLabel,
          ...(needsApproval ? { approval: true } : {}),
        });
      }
      return {
        sessionId: activeSessionId,
        projectPath: activePath,
        title: displayTitle,
        runningCount,
        approvalCount,
        targets,
        outcomes: status?.backgroundOutcomes || [],
      };
    },
    activateNotificationTarget: (target) => {
      const targetSession = (target?.sessionId || '').trim();
      const targetPath = (target?.projectPath || '').trim();
      const currentPath = state.status?.workspace || '';
      const currentSession = state.status?.session?.activeId || '';
      if (targetPath && (!currentPath || projectPathKey(targetPath) !== projectPathKey(currentPath))) {
        const isDefault = isDefaultTask(targetPath);
        void launchProject(
          targetPath,
          elements.newTaskButton,
          isDefault,
          true,
          targetSession ? { sessionId: targetSession } : {},
        );
        return;
      }
      if (targetSession && targetSession !== currentSession) {
        void updateSession({ action: 'resume', sessionId: targetSession });
        return;
      }
      if (state.pendingApproval) {
        showConversation();
        elements.approvalPanel.focus({ preventScroll: true });
        elements.approvalPanel.scrollIntoView({ block: 'nearest' });
      } else {
        showConversation();
        elements.prompt.focus();
      }
    },
  });\n`;
