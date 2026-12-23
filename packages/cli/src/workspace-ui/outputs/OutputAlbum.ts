import type { DeskControls } from "../WorkbenchDesk.js";
import type { AlbumSource, OutputGroup, outputGroups } from "./OutputGroups.js";

export interface AlbumControls extends Pick<DeskControls, "node" | "t"> {
  popup: (
    origin: HTMLElement,
    point: Pick<MouseEvent, "clientX" | "clientY"> | undefined,
    actions: { label: string; run: () => void; shortcut?: string; keywords?: string }[],
    search?: string,
  ) => void;
}

/** A compact index over the board's existing panes. Never copy or reparent a player. */
export function createOutputAlbum(
  { node, t, popup }: AlbumControls,
  grid: HTMLElement,
  viewport: HTMLElement,
  filter: HTMLInputElement,
  build: typeof outputGroups,
  peek: (path: string) => void,
  didRelease: () => void,
  update: (path?: string, scroll?: number | "reveal") => void,
) {
  let key = "", manual: unknown = [], signature = "";
  let model = build({ paths: [], turns: [], key: "" }, []);
  let inside = "", savedTop = 0;
  const group = () => model.get(inside);
  const cue = node("span", null, "album-cue");
  cue.hidden = true;
  grid.append(cue);
  let cancel: (() => void) | undefined;
  function cancelDrag() {
    if (!cancel) return false;
    cancel();
    return true;
  }
  const bar = node("div", null, "album-tools");
  const types = node("select", null, "album-type");
  types.setAttribute("aria-label", t("File type", "文件类型", "檔案類型"));
  const kinds = [
    t("All types", "全部类型", "全部類型"),
    t("Images", "图片", "圖片"),
    t("Videos", "视频", "影片"),
    t("Documents", "文档", "文件"),
    t("Code & web", "代码和网页", "程式碼和網頁"),
    t("Other", "其他", "其他"),
  ];
  kinds.forEach((kind, i) => {
    const opt = node("option", kind);
    opt.value = String(i);
    types.append(opt);
  });
  function kind(p: string) {
    if (/\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(p)) return 1;
    if (/\.(mp4|mov|webm|m4v)$/i.test(p)) return 2;
    if (/\.(md|txt|pdf|pptx?|docx?|xlsx?|csv|tsv|rtf)$/i.test(p)) return 3;
    if (
      /\.(html?|css|jsx?|tsx?|mjs|vue|json|yaml|yml|py|rb|java|sql|swift|go|rs|sh|c|cpp|h)$/i.test(
        p,
      )
    ) return 4;
    return 5;
  }
  const search = node("div", null, "album-search");
  search.append(filter, types);
  grid.prepend(bar, search);
  const makeButton = (text: string, label: string, run: () => void) => {
    const b = node("button", text);
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.onclick = e => {
      e.stopPropagation();
      run();
    };
    return b;
  };
  const name = node("input", null, "album-name");
  name.maxLength = 60;
  name.title = t("Rename group", "重命名分组", "重新命名群組");
  name.setAttribute("aria-label", name.title);
  const out = t("Move out of group", "移出分组", "移出群組");
  const drop = node("span", out, "album-out");
  const title = (g: OutputGroup) => g.name || g.cover.split("/").pop()!.replace(/\.[^.]+$/, "");
  function persist() {
    manual = model.saved();
    if (key) {
      try {
        localStorage.setItem(key, JSON.stringify(manual));
      } catch { /* Session only. */ }
    }
  }
  function leave() {
    const prior = group();
    inside = "";
    update(prior?.cover, savedTop);
  }
  const back = makeButton("‹", t("All outputs", "全部产物", "全部產物"), leave);
  const split = t("Ungroup", "解散分组", "解散群組");
  const cover = t("Set cover", "设为封面", "設為封面");
  function ungroup(path: string) {
    const g = model.get(path);
    if (!g || g.paths.length < 2) return;
    model.dissolve(g);
    persist();
    if (inside) leave();
    else update(path);
  }
  function setCover(path: string) {
    const g = model.get(path);
    if (!g || g.paths.length < 2) return;
    model.edit(g, g.name, path);
    persist();
    update(path);
  }
  function join(from: string, to: string) {
    if (!model.get(from) || !model.get(to)) return;
    const joined = model.join(from, to);
    persist();
    update(joined.cover, "reveal");
  }
  function rename(path: string) {
    if (!inside && !open(path)) return;
    name.focus({ preventScroll: true });
    name.select();
  }
  const more = makeButton("•••", t("Group actions", "分组操作", "群組操作"), () => {
    if (inside)
      popup(more, undefined, [
        { label: name.title, run: () => rename(inside) },
        { label: split, run: () => ungroup(inside) },
      ]);
  });
  more.setAttribute("aria-haspopup", "menu");
  bar.append(back, name, more, drop);
  name.onchange = () => {
    const g = group();
    if (!g) return;
    model.edit(g, name.value, g.cover);
    name.value = title(group()!);
    persist();
  };
  name.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === "Escape" || e.key === "Enter") {
      e.stopPropagation();
      e.preventDefault();
      if (e.key === "Escape" && group()) name.value = title(group()!);
      name.blur();
      grid.querySelector<HTMLElement>(".output-pane.is-current:not([hidden])")?.focus({
        preventScroll: true,
      });
    }
  };
  function detach(path: string) {
    const rest = model.detach(path);
    persist();
    if (rest && rest.paths.length > 1) {
      inside = rest.cover;
      update(inside);
    } else {
      inside = "";
      update(path, savedTop);
    }
  }
  function open(path: string) {
    const g = model.get(path);
    if (!g || g.paths.length < 2 || inside || filtered()) return false;
    savedTop = viewport.scrollTop;
    inside = g.cover;
    update(inside, 0);
    return true;
  }
  function showActions(pane: HTMLElement, event: MouseEvent | KeyboardEvent) {
    if (!grid.classList.contains("is-album")) return;
    const path = pane.dataset.path!;
    const g = model.get(path);
    if (!g) return;
    event.preventDefault();
    event.stopPropagation();
    cancelDrag();
    pane.focus({ preventScroll: true });
    const point = event instanceof MouseEvent ? event : undefined;
    const actions: Parameters<AlbumControls["popup"]>[2] = [];
    const stack = g.paths.length > 1 && !inside && !filtered();
    if (stack)
      actions.push({ label: t("Open group", "打开分组", "打開群組"), run: () => open(path) });
    actions.push({
      label: t("Quick look", "快速预览", "快速預覽"),
      shortcut: t("Space", "空格", "空白鍵"),
      run: () => peek(path),
    });
    if (inside && g.paths.length > 1) {
      if (path !== g.cover) actions.push({ label: cover, run: () => setCover(path) });
      actions.push({ label: out, run: () => detach(path) });
    }
    if (!inside && !filtered() && model.groups().length > 1) {
      actions.push({
        label: t("Merge into…", "合并到…", "合併到…"),
        run: () => {
          const options = model.groups().filter(other => !other.paths.includes(path)).map(
            other => ({
              label: other.paths.length > 1 ? title(other) : other.cover.split("/").pop()!,
              shortcut: other.paths.length > 1 ? String(other.paths.length) : undefined,
              keywords: other.paths.join(" · "),
              run: () => join(path, other.cover),
            }),
          );
          if (options.length)
            popup(
              pane,
              point,
              options,
              t("Find file or group", "搜索文件或分组", "搜尋檔案或群組"),
            );
        },
      });
    }
    if (stack || inside)
      actions.push(
        { label: name.title, run: () => rename(path) },
        { label: split, run: () => ungroup(path) },
      );
    popup(pane, point, actions);
  }
  function mount(pane: HTMLElement, path: string) {
    const actions = node("div", null, "album-member");
    const set = makeButton("☆", cover, () => setCover(path));
    set.className = "album-star";
    actions.append(set, makeButton("↗", out, () => detach(path)));
    pane.append(actions, node("span", null, "album-count"));
    pane.oncontextmenu = event => showActions(pane, event);
    pane.addEventListener("keydown", event => {
      if (
        event.target === pane
        && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
      )
        showActions(pane, event);
    });
  }
  function decorate(pane: HTMLElement, path: string, enabled: boolean) {
    if (enabled) pane.setAttribute("aria-haspopup", "menu");
    else pane.removeAttribute("aria-haspopup");
    const g = enabled ? model.get(path) : undefined;
    const stack = g && g.paths.length > 1 && !inside && !filtered() ? g : undefined;
    pane.classList.toggle("is-stack", !!stack);
    pane.classList.toggle("is-member", !!g && !!inside && !filtered());
    const caption = pane.querySelector<HTMLElement>(".output-caption")!;
    const label = stack ? title(stack) : path.split("/").pop()!;
    if (caption.textContent !== label) caption.textContent = label;
    caption.title = stack ? label : path;
    const count = pane.querySelector<HTMLElement>(".album-count")!;
    const badge = stack ? String(stack.paths.length) : "";
    if (count.textContent !== badge) count.textContent = badge;
    pane.setAttribute("aria-label", stack ? label + " · " + badge : path);
    if (g && inside) {
      const star = pane.querySelector<HTMLButtonElement>(".album-star")!;
      star.setAttribute("aria-pressed", String(g.cover === path));
      star.textContent = g.cover === path ? "★" : "☆";
    }
  }
  const filtered = () => !!filter.value.trim() || Number(types.value) > 0;
  function paths() {
    if (filtered()) {
      const q = filter.value.trim().toLowerCase();
      return model.groups().flatMap(g =>
        g.paths.filter(p =>
          (!Number(types.value) || kind(p) === Number(types.value))
          && (p.toLowerCase().includes(q) || g.name.toLowerCase().includes(q))
        )
      );
    }
    return group()?.paths || model.groups().map(g => g.cover);
  }
  function sync(source: AlbumSource) {
    const next = JSON.stringify(source);
    if (next === signature) return false;
    cancelDrag();
    signature = next;
    if (key !== source.key) {
      key = source.key;
      manual = [];
      if (key) {
        try {
          manual = JSON.parse(localStorage.getItem(key) || "[]");
        } catch { /* Ignore invalid preferences. */ }
      }
    }
    model = build(source, manual);
    if (!group() || group()!.paths.length < 2) inside = "";
    return true;
  }
  function toolbar(active: boolean, total: number, preview: boolean) {
    if (!active || preview) cancelDrag();
    const g = active && !preview ? group() : undefined;
    bar.hidden = !g;
    search.hidden = preview || !!g || total < 5;
    types.hidden = !active || total < 20;
    if (g && document.activeElement !== name) name.value = title(g);
  }
  // Pointer capture also works with WebKit's desktop file-drop integration.
  function drag(pane: HTMLElement, e: PointerEvent, click: () => void) {
    const path = pane.dataset.path!;
    cancelDrag();
    const clearBoardSelection = () => {
      const sel = grid.ownerDocument.defaultView?.getSelection?.();
      if (!sel || !sel.rangeCount) return;
      if (
        (sel.anchorNode && grid.contains(sel.anchorNode))
        || (sel.focusNode && grid.contains(sel.focusNode))
      ) {
        sel.removeAllRanges();
      }
    };
    clearBoardSelection();
    pane.setPointerCapture(e.pointerId);
    const source = pane.getBoundingClientRect();
    const canDrag = !filtered() && (!!inside || model.groups().length > 1);
    const tip = inside
      ? t("Drag outside to remove", "拖到组外移出", "拖到群組外移出")
      : t("Drag onto another item", "拖到另一项上合并", "拖到另一項上合併");
    const startTop = viewport.scrollTop;
    let scrollFrame = 0;
    let moved = false, target: HTMLElement | undefined;
    const clear = () => {
      pane.onpointermove =
        pane.onpointerup =
        pane.onpointercancel =
        pane.onlostpointercapture =
          null;
      cancel = undefined;
      cue.hidden = true;
      pane.style.removeProperty("transform-origin");
      if (pane.hasPointerCapture(e.pointerId)) pane.releasePointerCapture(e.pointerId);
      cancelAnimationFrame(scrollFrame);
      target?.classList.remove("drop-target");
      pane.classList.remove("album-dragging");
      pane.style.removeProperty("translate");
      grid.classList.remove("album-drag");
      clearBoardSelection();
      didRelease();
    };
    cancel = clear;
    pane.onpointercancel = pane.onlostpointercapture = p => {
      if (p.pointerId === e.pointerId) clear();
    };
    pane.onpointermove = p => {
      if (p.pointerId !== e.pointerId || !pane.isConnected) return;
      if (!canDrag) {
        if (Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) >= 5) moved = true;
        return;
      }
      const x = p.clientX - e.clientX, y = p.clientY - e.clientY;
      if (!moved && Math.hypot(x, y) < 5) return;
      if (!moved) {
        pane.style.transformOrigin = (e.clientX - source.left) + "px " + (e.clientY - source.top)
          + "px";
        moved = true;
        clearBoardSelection();
      }
      grid.classList.add("album-drag");
      pane.classList.add("album-dragging");
      cancelAnimationFrame(scrollFrame);
      const bounds = viewport.getBoundingClientRect();
      const speed = inside
        ? 0
        : p.clientY < bounds.top + 28
        ? -6
        : p.clientY > bounds.bottom - 28
        ? 6
        : 0;
      if (speed) {
        const before = viewport.scrollTop;
        viewport.scrollTop += speed;
        if (before !== viewport.scrollTop)
          scrollFrame = requestAnimationFrame(() => pane.onpointermove?.(p));
      }
      pane.style.translate = x + "px " + (y + viewport.scrollTop - startTop) + "px";
      const previous = target;
      const hit = document.elementFromPoint(p.clientX, p.clientY);
      target = inside
        ? (hit && !viewport.contains(hit) ? bar : undefined)
        : hit?.closest<HTMLElement>(".output-pane") || undefined;
      if (!target || !grid.contains(target) || target === pane) target = undefined;
      // Keep an edge drop stable when the destination gently scales inward.
      if (!target && previous && previous !== bar && !inside) {
        const r = previous.getBoundingClientRect();
        const dx = r.width * .025, dy = r.height * .025;
        if (
          p.clientX >= r.left - dx && p.clientX <= r.right + dx && p.clientY >= r.top - dy
          && p.clientY <= r.bottom + dy
        ) target = previous;
      }
      if (previous !== target) {
        previous?.classList.remove("drop-target");
        target?.classList.add("drop-target");
      }
      const message = target === bar
        ? t("Release to remove", "松开移出分组", "放開移出群組")
        : target
        ? t("Release to merge", "松开合并", "放開合併")
        : tip;
      if (cue.textContent !== message) cue.textContent = message;
      cue.hidden = false;
      cue.classList.toggle("is-ready", !!target);
      const rect = grid.getBoundingClientRect();
      cue.style.left = Math.max(
        4,
        Math.min(rect.width - cue.offsetWidth - 4, p.clientX - rect.left - cue.offsetWidth / 2),
      ) + "px";
      cue.style.top =
        Math.max(4, Math.min(rect.height - cue.offsetHeight - 4, p.clientY - rect.top + 16)) + "px";
    };
    pane.onpointerup = p => {
      if (p.pointerId !== e.pointerId) return;
      clear();
      if (!moved) {
        if (p.detail < 2) click();
        return;
      }
      if (target === bar) detach(path);
      else if (target?.dataset.path) join(path, target.dataset.path);
    };
  }
  return {
    cancelDrag,
    dragging: () => !!cancel,
    members: (path: string) => model.get(path)?.paths,
    mount,
    decorate,
    open,
    leave,
    paths,
    sync,
    toolbar,
    drag,
    types,
    filtered,
    inside: () => !!inside,
    groupName: () => group() ? title(group()!) : "",
    groupSize: () => group()?.paths.length || 0,
    clear() {
      cancelDrag();
      key = signature = inside = "";
      savedTop = 0;
      types.value = "0";
      manual = [];
      model = build({ paths: [], turns: [], key: "" }, []);
    },
  };
}
