interface SidebarDragHost {
  sidebar: HTMLElement;
  reorder: (scope: string, ids: string[], from: number, to: number) => void;
  expandPins: () => void;
  pinAction: (
    row: HTMLElement,
    button: HTMLElement,
    remove: boolean,
  ) => (() => Promise<void>) | undefined;
  canTransfer: (button: HTMLElement) => boolean;
  transfer: (sessionId: string, target: HTMLElement) => void;
  refresh: () => void;
}

/** Geometry is shared by project, chat and pinned rows. Distances are CSS pixels. */
export function sidebarMotion() {
  const factor = (distance: number) => Math.min(1, (1 - 16 / (16 + distance)) / (1 - 16 / 96));
  return {
    offset: (delta: number, reach: number) => delta > 0 ? delta / (1 + delta / reach) : delta * .45,
    // Slow down smoothly outside the window and never expose more than 44px.
    overhang: (left: number) => left >= 0 ? 0 : Math.round(-left / (1 - left / 44)),
    attraction: (distance: number) =>
      Math.max(0, 1 - 5 * Math.max(0, Math.min(1, (20 - distance) / 15)) / Math.max(1, distance)),
    factor,
  };
}

/** Reorder siblings, pin to the sidebar, or transfer a Task to an explicit folder. */
export function bindSidebarDrag(host: SidebarDragHost, motion: ReturnType<typeof sidebarMotion>) {
  const { sidebar } = host;
  type EdgeBridge = { postMessage: (body: Record<string, unknown>) => Promise<unknown> };
  const bridge = (window as Window & {
    webkit?: { messageHandlers?: { cobunDesktopSidebarDrag?: EdgeBridge } };
  }).webkit?.messageHandlers?.cobunDesktopSidebarDrag;
  const pinned = document.getElementById("pinnedSection")!;
  const pinList = document.getElementById("pinnedSectionBody")!;
  const orderScope = (row: HTMLElement) =>
    row.parentElement === pinList
      ? pinList.dataset.pinScope!
      : row.dataset.orderScope!;
  const standalone = document.getElementById("standaloneDrop")!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const animations = new WeakMap<HTMLElement, Animation>();
  const siblings = (row: HTMLElement) =>
    Array.from(row.parentElement!.children).filter((child): child is HTMLElement =>
      child instanceof HTMLElement && (row.parentElement === pinList
        ? !!child.dataset.pinKey
        : child.dataset.orderScope === row.dataset.orderScope && !!child.dataset.orderId)
    );
  const ids = (rows: HTMLElement[]) => rows.map(row => row.dataset.pinKey ?? row.dataset.orderId!);
  function subject(target: EventTarget | null) {
    if (!(target instanceof Element) || target.closest("input,[data-editing]")) return;
    const selector =
      ".project-toggle,.registered-project-open,.recent-session,.pinned-chat-preview";
    // WebKit may hit the row itself while its content returns from a drag.
    // Only expand a bare row hit, never a pin, menu or archive button.
    const button = target.matches(".session-row,.pinned-chat-row,.registered-project")
      ? target.querySelector<HTMLButtonElement>(selector)
      : target.closest<HTMLButtonElement>(selector);
    const row = button?.closest<HTMLElement>("[data-order-scope]");
    if (!button || button.disabled || !row || !sidebar.contains(row)) return;
    const line = row.dataset.orderScope === "projects"
      ? row.querySelector<HTMLElement>(".registered-project")!
      : row;
    return { row, line, button };
  }
  function animate(
    node: HTMLElement,
    frames: Keyframe[],
    duration: number,
    easing = "cubic-bezier(.24,.38,.32,1)",
  ) {
    if (duration > 0 && !reduced.matches)
      return node.animate(frames, { duration, easing, fill: "backwards" });
  }
  function begin(event: PointerEvent, source: NonNullable<ReturnType<typeof subject>>) {
    const { row, button, line } = source;
    const peers = siblings(row), parent = row.parentElement!;
    const original = peers.indexOf(row);
    const fromPins = parent === pinList;
    let armed = false;
    const transfer = !fromPins && host.canTransfer(button);
    const pin = host.pinAction(row, button, fromPins);
    if (peers.length < 2 && !transfer && !pin) return;
    const others = peers.filter(peer => peer !== row);
    const after = peers.at(-1)!.nextElementSibling;
    let slot = original, ghost: HTMLElement | undefined, target: HTMLElement | null = null;
    let frame = 0;
    const origin = line.getBoundingClientRect();
    const pointer = event.pointerId;
    let edgeWidth = 0, edgeTop = 0;
    let edgeColor: number[] | undefined;
    // Only the solid leading edge crosses into AppKit. Keep all text in the WebView.
    function updateEdge(width: number, top = 0) {
      if (edgeWidth === width && (!width || edgeTop === top)) return;
      if (edgeWidth !== width) ghost!.style.setProperty("--sidebar-overhang", width + "px");
      edgeWidth = width;
      edgeTop = top;
      if (!bridge) return;
      if (!width) {
        void bridge.postMessage({ action: "hide" }).catch(() => {});
        return;
      }
      if (!edgeColor) {
        const hint = ghost!.querySelector<HTMLElement>(".sidebar-pin-feedback")!;
        // Resolve color-mix() in the current theme to 8-bit sRGB once per drag.
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = getComputedStyle(hint).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        edgeColor = Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
      }
      void bridge.postMessage({
        action: "show",
        width,
        top,
        height: origin.height,
        color: edgeColor,
      }).catch(() => {});
    }
    const oldMin = parent.style.minHeight;
    const scroller = (() => {
      for (
        let node: HTMLElement | null = parent;
        node && sidebar.contains(node);
        node = node.parentElement
      ) {
        if (
          node.scrollHeight > node.clientHeight + 1
          && /scroll|auto/.test(getComputedStyle(node).overflowY)
        ) return node;
      }
      return null;
    })();
    function reflow(change: () => void, duration = 120) {
      const before = others.map(node => node.getBoundingClientRect().top);
      for (const node of others) animations.get(node)?.cancel();
      change();
      const offsets = others.map((node, i) => before[i] - node.getBoundingClientRect().top);
      others.forEach((node, i) => {
        if (Math.abs(offsets[i]) < .5) return;
        const animation = animate(
          node,
          [{ transform: "translateY(" + offsets[i] + "px)" }, { transform: "none" }],
          duration,
          "cubic-bezier(.21,.78,.23,1)",
        );
        if (animation) animations.set(node, animation);
      });
    }
    function place(next: number) {
      if (next === slot) return;
      reflow(() => parent.insertBefore(row, others[next] ?? after));
      slot = next;
    }
    function lift() {
      sidebar.setPointerCapture(pointer);
      ghost = line.cloneNode(true) as HTMLElement;
      ghost.removeAttribute("id");
      for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id");
      ghost.inert = true;
      ghost.setAttribute("aria-hidden", "true");
      ghost.classList.add("sidebar-floating");
      ghost.style.width = origin.width + "px";
      ghost.style.height = origin.height + "px";
      document.body.append(ghost);
      document.body.classList.add("sidebar-sorting");
      if (pin) {
        const template = document.getElementById("sidebarPinFeedback") as HTMLTemplateElement;
        const hint = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
        hint.querySelector("span")!.textContent =
          button.querySelector(".project-copy strong, .recent-session-title-text")?.textContent
          || button.textContent;
        hint.append((fromPins ? hint.dataset.unpin : hint.dataset.pin) || "");
        ghost.append(hint);
      }
      if (line !== row) parent.style.minHeight = parent.offsetHeight + "px";
      reflow(() => row.classList.add("sidebar-gap"));
    }
    function destination(x: number, y: number) {
      if (!transfer) return null;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !sidebar.contains(hit)) return null;
      return hit.closest<HTMLElement>("#standaloneDrop")
        ?? hit.closest(".registered-project")?.querySelector<HTMLElement>(
          ".registered-project-open[data-project-path]",
        ) ?? null;
    }
    function move(e: PointerEvent) {
      if (
        !row.isConnected || row.parentElement !== parent
        || others.some(peer => peer.parentElement !== parent)
      ) return end(false);
      const x = e.clientX, y = e.clientY;
      if (!ghost) {
        if (Math.hypot(x - event.clientX, y - event.clientY) < 6) return;
        lift();
      }
      e.preventDefault();
      cancelAnimationFrame(frame);
      const drift = y - event.clientY;
      const left = origin.left + motion.offset(x - event.clientX, 210);
      const top = origin.top + drift;
      // The visible edge is the entire gesture. A return immediately restores normal dragging.
      const overhang = pin ? motion.overhang(left) : 0;
      armed = overhang > 0;
      ghost!.classList.toggle("is-pinning", armed);
      const vertical = !armed && Math.abs(drift) > 14;
      if (transfer)
        standalone.hidden = !vertical || document.body.classList.contains("task-no-project");
      if (scroller && vertical) {
        const box = scroller.getBoundingClientRect();
        const speed = y < box.top + 26 ? -9 : y > box.bottom - 26 ? 9 : 0;
        if (speed && x <= box.right + 96 && y > box.top - 40 && y < box.bottom + 40) {
          frame = requestAnimationFrame(() => {
            const prior = scroller.scrollTop;
            scroller.scrollTop += speed;
            if (ghost && scroller.scrollTop !== prior) move(e);
          });
        }
      }
      const drop = vertical ? destination(x, y) : null;
      if (target !== drop) {
        target?.classList.remove("is-chat-target");
        target = drop;
        target?.classList.add("is-chat-target");
      }
      const box = line.getBoundingClientRect();
      const center = top + origin.height / 2;
      const height = row.offsetHeight;
      let cursor = box.top + height / 2;
      const edges = others.map(peer => peer.offsetHeight);
      const gap = parseFloat(getComputedStyle(parent).rowGap) || 0;
      for (let i = 0; i < slot; i++) cursor -= edges[i] + gap;
      const start = cursor - height / 2;
      let next = 0;
      for (const [i, size] of edges.entries()) {
        if (center > cursor + (size + gap) / 2 + (i < slot ? -2 : 2)) next++;
        cursor += size + gap;
      }
      const slack = Math.max(52, origin.height * 1.6);
      const inside = x >= 0 && x <= innerWidth && y >= start - slack
        && y <= cursor + height / 2 + slack;
      place(!armed && !target && inside ? next : original);
      const to = line.getBoundingClientRect();
      const boundedLeft = armed ? -overhang : Math.max(0, left);
      const dx = Math.min(innerWidth - origin.width - 3, boundedLeft) - to.left;
      const dy = Math.max(1, Math.min(innerHeight - origin.height - 1, top)) - to.top;
      const distance = Math.hypot(dx, dy);
      const follow = armed ? 1 : motion.attraction(distance);
      const paintX = to.left + dx * follow;
      const paintY = to.top + dy * follow;
      updateEdge(overhang, paintY);
      ghost!.style.transform = "translate3d(" + paintX + "px,"
        + paintY + "px,0)";
      ghost!.style.setProperty("--lift", motion.factor(distance * follow) * 100 + "%");
    }
    function end(commit: boolean) {
      active = undefined;
      cancelAnimationFrame(frame);
      if (!ghost) return;
      const from = ghost.getBoundingClientRect();
      const style = getComputedStyle(ghost);
      const surface = { backgroundColor: style.backgroundColor, boxShadow: style.boxShadow };
      updateEdge(0);
      ghost.remove();
      ghost = undefined;
      target?.classList.remove("is-chat-target");
      standalone.hidden = true;
      document.body.classList.remove("sidebar-sorting");
      if (sidebar.hasPointerCapture(pointer)) sidebar.releasePointerCapture(pointer);
      const block = (click: MouseEvent) => {
        click.preventDefault();
        click.stopImmediatePropagation();
      };
      document.addEventListener("click", block, { capture: true, once: true });
      setTimeout(() => document.removeEventListener("click", block, true), 0);
      const intact = row.parentElement === parent && row.isConnected
        && others.every(peer => peer.parentElement === parent);
      if (intact && (!commit || armed || target)) place(original);
      const release = () => {
        row.classList.remove("sidebar-gap");
        parent.style.minHeight = oldMin;
      };
      if (intact && line !== row) reflow(release, 65);
      else release();
      if (intact) {
        const to = line.getBoundingClientRect();
        const dx = from.left - to.left, dy = from.top - to.top;
        const factor = motion.factor(Math.hypot(dx, dy));
        if (!armed && !target) {
          animate(line, [
            { transform: "translate3d(" + dx + "px," + dy + "px,0)", zIndex: 2 },
            { transform: "none", zIndex: 2 },
          ], 20 * factor);
          animate(line, [surface, {}], 96 * factor, "ease-out");
        }
        if (commit && armed && pin) {
          const { orderScope, orderId } = row.dataset;
          void pin().then(() => {
            if (active || !pinned.isConnected) return;
            const match = Array.from(
              (fromPins ? sidebar : pinned).querySelectorAll<HTMLElement>("[data-order-id]"),
            ).find(
              item =>
                (item.parentElement === pinList) !== fromPins && item.dataset.orderId === orderId
                && item.dataset.orderScope === orderScope,
            );
            if (!fromPins && match) host.expandPins();
            const item = orderScope === "projects"
              ? match?.querySelector(".registered-project")
              : match;
            item?.scrollIntoView({ block: "nearest" });
          });
        } else if (commit && target && button.dataset.sessionId && host.canTransfer(button))
          host.transfer(button.dataset.sessionId, target);
        else if (commit && slot !== original)
          host.reorder(orderScope(row), ids(siblings(row)), original, slot);
      }
      host.refresh();
    }
    return { pointer, move, end, lifted: () => !!ghost };
  }
  let active: ReturnType<typeof begin>;
  sidebar.addEventListener("pointerdown", e => {
    if (e.button !== 0 || !e.isPrimary || active || e.pointerType === "touch") return;
    const source = subject(e.target);
    if (source) active = begin(e, source);
  });
  window.addEventListener("pointermove", e => {
    if (active?.pointer === e.pointerId) {
      if (e.buttons) active.move(e);
      else active.end(false);
    }
  });
  window.addEventListener("pointerup", e => {
    if (active?.pointer !== e.pointerId) return;
    if (active.lifted()) active.move(e);
    active?.end(true);
  }, true);
  const cancel = () => active?.end(false);
  window.addEventListener("blur", cancel);
  for (const type of ["pointercancel", "lostpointercapture"])
    sidebar.addEventListener(type, e => {
      if (e instanceof PointerEvent && active?.pointer === e.pointerId) cancel();
    });
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && active) {
      e.stopImmediatePropagation();
      cancel();
    }
  }, true);
  sidebar.addEventListener("keydown", e => {
    if (!e.altKey || active || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
    const source = subject(e.target);
    if (!source) return;
    e.preventDefault();
    const { row, button } = source, peers = siblings(row);
    const down = e.key === "ArrowDown";
    const other = peers[peers.indexOf(row) + (down ? 1 : -1)];
    if (!other) return;
    if (down) other.after(row);
    else other.before(row);
    host.reorder(
      orderScope(row),
      ids(siblings(row)),
      peers.indexOf(row),
      peers.indexOf(other),
    );
    button.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  });
  return { dragging: () => !!active?.lifted(), cancel };
}
