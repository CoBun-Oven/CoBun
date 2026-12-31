/** Replace distant runs of static rows by their measured height. Keep interactive rows live. */
export function createHistoryWindow(
  list: HTMLElement,
  viewport: HTMLElement,
  repaint: () => void,
) {
  const view = list.ownerDocument?.defaultView;
  const hidden = new Map<string, HTMLElement>();
  const groups = new Map<HTMLElement, string[]>();
  // Timeline rebuilds need only live rows and one representative per spacer.
  const projected = new Set<string>();
  let frame = 0;

  function release(node: HTMLElement) {
    for (const id of groups.get(node) ?? []) {
      hidden.delete(id);
      projected.add(id);
    }
    groups.delete(node);
  }

  function refresh() {
    frame = 0;
    if (!viewport.clientHeight || (!groups.size && list.childElementCount <= 300)) return;
    const bounds = viewport.getBoundingClientRect();
    const margin = bounds.height * 2;
    const rows = Array.from(list.children) as HTMLElement[];
    const selection = list.ownerDocument.getSelection();
    const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    const gap = parseFloat(view!.getComputedStyle(list).rowGap) || 0;
    let changed = false;
    let batch: string[] = [];
    let measured = 0;
    function fold() {
      if (batch.length >= 4) {
        const ids = batch;
        const spacer = list.ownerDocument.createElement("div");
        spacer.setAttribute("aria-hidden", "true");
        spacer.dataset.historyRows = String(ids.length);
        spacer.dataset.historyFirst = ids[0];
        // Preserve fractional line heights and the flex gaps inside the collapsed group.
        const height = measured + gap * (ids.length - 1);
        spacer.style.height = height + "px";
        groups.set(spacer, ids);
        for (const id of ids) {
          hidden.set(id, spacer);
          if (id !== ids[0]) projected.delete(id);
        }
        changed = true;
      }
      batch = [];
      measured = 0;
    }
    for (const [index, row] of rows.entries()) {
      const rect = row.getBoundingClientRect();
      const distance = Math.max(bounds.top - rect.bottom, rect.top - bounds.bottom);
      if (groups.has(row) && distance < margin) {
        release(row);
        changed = true;
      }
      if (
        distance < margin * 2 || index >= rows.length - 40 || !row.dataset.messageId
        || row.dataset.resumedReply || row.contains(list.ownerDocument.activeElement)
        || range?.intersectsNode(row)
        || row.querySelector(
          "video, audio, details[open], [aria-expanded=true], textarea, .is-editing, .reply-versions",
        )
        || Array.from(row.querySelectorAll("pre")).some(pre => pre.scrollLeft || pre.scrollTop)
      ) {
        fold();
      } else {
        batch.push(row.dataset.messageId);
        measured += rect.height;
        if (batch.length === 32) fold();
      }
    }
    fold();
    if (changed) repaint();
  }

  function schedule() {
    if (view && !frame && (groups.size || list.childElementCount > 300))
      frame = view.requestAnimationFrame(refresh);
  }
  viewport.addEventListener?.("scroll", schedule, { passive: true });
  return {
    schedule,
    ids: () => projected.values(),
    include(id: string) {
      const group = hidden.get(id);
      if (group) release(group);
      projected.add(id);
    },
    remove(id: string) {
      const group = hidden.get(id);
      if (group) release(group);
      projected.delete(id);
    },
    spacer: (id: string) => hidden.get(id),
    reveal(id: string) {
      const node = hidden.get(id);
      if (node) release(node);
      return Boolean(node);
    },
    reset() {
      projected.clear();
      hidden.clear();
      groups.clear();
      if (frame) view?.cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
