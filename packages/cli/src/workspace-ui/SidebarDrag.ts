interface SidebarDragHost {
  sidebar: HTMLElement;
  reorder: (scope: string, ids: string[], from: number, to: number) => void;
  canTransfer: (button: HTMLElement) => boolean;
  transfer: (sessionId: string, target: HTMLElement) => void;
  refresh: () => void;
}

/** Geometry is shared by project, chat and pinned rows. Distances are CSS pixels. */
export function sidebarMotion() {
  const factor = (distance: number) => Math.min(1, (1 - 16 / (16 + distance)) / (1 - 16 / 96));
  return {
    offset: (delta: number, reach: number) => delta > 0 ? delta / (1 + delta / reach) : delta * .45,
    attraction: (distance: number) =>
      Math.max(0, 1 - 5 * Math.max(0, Math.min(1, (20 - distance) / 15)) / Math.max(1, distance)),
    factor,
  };
}

/** Reorder siblings only. An explicit destination folder still accepts Task transfers. */
export function bindSidebarDrag(host: SidebarDragHost, motion: ReturnType<typeof sidebarMotion>) {
  const { sidebar } = host;
  const standalone = document.getElementById("standaloneDrop")!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const animations = new WeakMap<HTMLElement, Animation>();
  const siblings = (row: HTMLElement) =>
    Array.from(row.parentElement!.children).filter((child): child is HTMLElement =>
      child instanceof HTMLElement && child.dataset.orderScope === row.dataset.orderScope
      && !!child.dataset.orderId
    );
  const ids = (rows: HTMLElement[]) => rows.map(row => row.dataset.orderId!);
  function subject(target: EventTarget | null) {
    if (!(target instanceof Element) || target.closest("input,[data-editing]")) return;
    const button = target.closest<HTMLButtonElement>(
      ".project-toggle,.registered-project-open,.recent-session,.pinned-chat-preview",
    );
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
    const transfer = host.canTransfer(button);
    if (peers.length < 2 && !transfer) return;
    const others = peers.filter(peer => peer !== row);
    const after = peers.at(-1)!.nextElementSibling;
    let slot = original, ghost: HTMLElement | undefined, target: HTMLElement | null = null;
    let frame = 0;
    const origin = line.getBoundingClientRect();
    const pointer = event.pointerId;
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
      if (transfer) standalone.hidden = document.body.classList.contains("task-no-project");
      if (line !== row) parent.style.minHeight = parent.offsetHeight + "px";
      reflow(() => row.classList.add("sidebar-gap"));
    }
    function destination(x: number, y: number) {
      const hit = document.elementFromPoint(x, y);
      return hit?.closest<HTMLElement>("#standaloneDrop")
        ?? hit?.closest(".registered-project")?.querySelector<HTMLElement>(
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
      if (scroller) {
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
      const drop = transfer ? destination(x, y) : null;
      if (target !== drop) {
        target?.classList.remove("is-chat-target");
        target = drop;
        target?.classList.add("is-chat-target");
      }
      const box = line.getBoundingClientRect();
      const left = origin.left + motion.offset(x - event.clientX, 210);
      const top = y - event.clientY + origin.top;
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
      place(!target && inside ? next : original);
      const to = line.getBoundingClientRect();
      const dx = Math.max(3, Math.min(innerWidth - origin.width - 3, left)) - to.left;
      const dy = Math.max(1, Math.min(innerHeight - origin.height - 1, top)) - to.top;
      const distance = Math.hypot(dx, dy);
      const follow = motion.attraction(distance);
      ghost!.style.transform = "translate3d(" + (to.left + dx * follow) + "px,"
        + (to.top + dy * follow) + "px,0)";
      ghost!.style.setProperty("--lift", motion.factor(distance * follow) * 100 + "%");
    }
    function end(commit: boolean) {
      active = undefined;
      cancelAnimationFrame(frame);
      if (!ghost) return;
      const from = ghost.getBoundingClientRect();
      const style = getComputedStyle(ghost);
      const surface = { backgroundColor: style.backgroundColor, boxShadow: style.boxShadow };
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
      if (intact && (!commit || target)) place(original);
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
        if (!target) {
          animate(line, [
            { transform: "translate3d(" + dx + "px," + dy + "px,0)", zIndex: 2 },
            { transform: "none", zIndex: 2 },
          ], 20 * factor);
          animate(line, [surface, {}], 96 * factor, "ease-out");
        }
        if (commit && target && button.dataset.sessionId && host.canTransfer(button))
          host.transfer(button.dataset.sessionId, target);
        else if (commit && slot !== original)
          host.reorder(row.dataset.orderScope!, ids(siblings(row)), original, slot);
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
      row.dataset.orderScope!,
      ids(siblings(row)),
      peers.indexOf(row),
      peers.indexOf(other),
    );
    button.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  });
  return { dragging: () => !!active?.lifted(), cancel };
}
