import type { bindOutputCurtain } from "./OutputCurtain.js";
import type { createMediaPreview } from "./MediaPreview.js";
import type { AlbumSource, albumLayout, outputGroups } from "./OutputGroups.js";
import type { createOutputAlbum, AlbumControls } from "./OutputAlbum.js";
import type { bindOutputViewport } from "./OutputViewport.js";
import type {
  compareOutputs,
  arrangeOutputs,
  fitOutput,
  resizeOutput,
  OutputRect,
} from "./OutputLayout.js";

/** One surface per path. Position in place so rearranging never restarts media. */
export function createOutputBoard(
  {
    node,
    t,
    popup,
    cite,
    composerDrop,
    archive,
    sourceAction,
    exportAction,
    load,
    loadMedia,
    refresh,
    mark,
  }: AlbumControls & {
    loadMedia: ReturnType<typeof createMediaPreview>;
    load: (view: HTMLElement, path: string, signal: AbortSignal) => Promise<void>;
    refresh: () => void;
    mark: (path: string) => HTMLElement;
  },
  { arrange, fit, resize, bindViewport, bindCurtain, compareLayout, makeAlbum, groups, tiles }: {
    arrange: typeof arrangeOutputs;
    fit: typeof fitOutput;
    resize: typeof resizeOutput;
    bindViewport: typeof bindOutputViewport;
    bindCurtain: typeof bindOutputCurtain;
    compareLayout: typeof compareOutputs;
    makeAlbum: typeof createOutputAlbum;
    groups: typeof outputGroups;
    tiles: typeof albumLayout;
  },
) {
  const grid = node("div", null, "output-board");
  const filter = node("input", null, "output-filter");
  filter.type = "search";
  filter.placeholder = t("Find by name or extension", "搜索文件名或扩展名", "搜尋檔名或副檔名");
  filter.setAttribute("aria-label", filter.placeholder);
  const viewport = node("div", null, "output-viewport");
  viewport.addEventListener("selectstart", e => {
    if (albumMode || !zoom) e.preventDefault();
  });
  const stage = node("div", null, "output-stage");
  const divider = bindCurtain(stage, { node, t });
  const empty = node("p", t("No matching files", "没有匹配的文件", "沒有符合的檔案"), "desk-hint");
  viewport.append(stage, empty);
  const controls = node("div", null, "output-zoom");
  const slider = node("input", null, "output-zoom-slider");
  const label = t("Canvas zoom", "画布缩放", "畫布縮放");
  slider.type = "range";
  // Equal travel for each doubling. The midpoint is always 100%.
  slider.min = "-100";
  slider.max = "100";
  slider.step = "any";
  slider.setAttribute("aria-label", label);
  function stepButton(text: string, name: string, factor: number) {
    const button = node("button", text);
    button.type = "button";
    button.title = name;
    button.setAttribute("aria-label", name);
    button.onclick = () => camera.zoom(camera.scale() * factor);
    return button;
  }
  const minus = stepButton("−", t("Zoom out", "缩小画布", "縮小畫布"), .8);
  const plus = stepButton("+", t("Zoom in", "放大画布", "放大畫布"), 1.25);
  controls.append(minus, slider, plus);
  const camera = bindViewport(viewport, stage, scale => {
    const percent = Math.round(scale * 100) + "%";
    slider.value = String(50 * Math.log2(scale));
    slider.setAttribute("aria-valuetext", percent);
    slider.title = label + " · " + percent;
    slider.style.setProperty("--fill", (Number(slider.value) + 100) / 2 + "%");
    minus.disabled = scale <= .25;
    plus.disabled = scale >= 4;
  });
  slider.oninput = () => camera.zoom(2 ** (Number(slider.value) / 50));
  slider.onkeydown = e => {
    if (e.key === "0") {
      e.preventDefault();
      camera.reset();
    }
  };
  grid.append(filter, viewport, controls);
  const panes = new Map<string, HTMLElement>();
  const ratios = new Map<string, number>();
  const positions = new Map<string, OutputRect>();
  const manual = new Map<string, OutputRect>();
  let order: string[] = [];
  let originalOrder: string[] = [];
  let current = "";
  let zoom = "", peekCover = "";
  let overview = camera.snapshot();
  let topLayer = 0;
  let width = 0, height = 0;
  let compact = false, albumMode = false, forced: boolean | undefined;
  let canvasView = camera.snapshot(), albumScroll = 0;
  let pendingMeasurement = false;
  let measureFrame = 0;
  let cancelMove: (() => void) | undefined;
  const previews = new Map<HTMLElement, AbortController>();
  // Metadata often arrives in a burst. Never reflow the drop targets under a live drag.
  function flushMeasurements() {
    if (measureFrame || !pendingMeasurement || cancelMove || album.dragging()) return;
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      if (cancelMove || album.dragging() || !pendingMeasurement) return;
      layout();
    });
  }
  function cancelDrag() {
    const move = cancelMove;
    move?.();
    return divider.cancelDrag() || album.cancelDrag() || !!move;
  }
  window.addEventListener("blur", cancelDrag);
  const album = makeAlbum(
    { node, t, popup, cite, composerDrop, archive, sourceAction, exportAction },
    grid,
    viewport,
    filter,
    groups,
    path => focus(path, true),
    flushMeasurements,
    (path, scroll) => {
      if (path) current = path;
      layout();
      if (scroll === "reveal") {
        // A merge may shift the destination off screen. Use its final position,
        // even while the old rows are animating into place.
        const box = positions.get(current);
        if (box) {
          const bottom = box.y + box.h + 12;
          if (box.y < viewport.scrollTop) viewport.scrollTop = box.y;
          else if (bottom > viewport.scrollTop + viewport.clientHeight)
            viewport.scrollTop = Math.min(box.y, bottom - viewport.clientHeight);
        }
      } else if (scroll !== undefined) viewport.scrollTop = scroll;
      if (path && !album.comparing()) panes.get(path)?.focus({ preventScroll: true });
      refresh();
    },
  );
  const matches = () => {
    if (albumMode) return (zoom && peekCover && album.members(peekCover)) || album.paths();
    const query = filter.value.trim().toLowerCase();
    return order.filter(path => path.toLowerCase().includes(query));
  };
  const aspect = (path: string) =>
    ratios.get(path) || (/\.(mp4|mov|webm)$/i.test(path) ? 16 / 9 : 1.35);
  const place = (pane: HTMLElement, box: OutputRect) => {
    pane.style.transform = "translate(" + box.x + "px," + box.y + "px)"
      + (albumMode && !zoom ? " scale(var(--tile-zoom, 1))" : "");
    pane.style.width = box.w + "px";
    pane.style.height = box.h + "px";
  };
  function frameCanvas(freePlacement: boolean) {
    grid.classList.toggle("is-free", freePlacement);
    camera.size(width, height, freePlacement ? positions.values() : undefined);
  }
  function layout() {
    if (!viewport.clientWidth || !viewport.clientHeight) return;
    pendingMeasurement = false;
    width = Math.max(1, viewport.clientWidth - 12);
    const narrow = width < 560;
    // A wider inspector must not exit an open group, filtered album or quick look.
    if (narrow !== compact && (forced === true || !manual.size)) {
      const reading = zoom || (albumMode && (album.inside() || album.filtered()));
      forced = reading ? albumMode : undefined;
    }
    compact = narrow;
    const previous = albumMode;
    albumMode = forced ?? compact;
    const switched = previous !== albumMode;
    if (switched) {
      if (previous) albumScroll = zoom ? overview.top : viewport.scrollTop;
      else canvasView = zoom ? overview : camera.snapshot();
      zoom = peekCover = "";
      camera.reset();
    }
    const paths = zoom ? [zoom] : matches();
    if (paths.length && !paths.includes(current)) current = paths[0];
    const gallery = albumMode && !zoom;
    grid.classList.toggle("is-album", gallery);
    album.toolbar(albumMode, order.length, !!zoom);
    // The album toolbar and canvas controls take different amounts of vertical space.
    // Measure the usable height after switching them, before saving a manual placement.
    controls.hidden = albumMode || !paths.length;
    const available = Math.max(1, viewport.clientHeight - 12);
    const visible = new Set(paths);
    const mediaRatios = gallery
      ? paths.map(p => ratios.get(p)).filter((r): r is number =>
        typeof r === "number" && Number.isFinite(r) && r > 0
      )
      : [];
    const docRatio = gallery && mediaRatios.length
      ? Math.max(1.35, Math.min(1.65, mediaRatios.reduce((a, b) => a + b, 0) / mediaRatios.length))
      : gallery
      ? 1.5
      : 1.35;
    const tileAspect = (path: string) =>
      ratios.get(path) || (/\.(mp4|mov|webm)$/i.test(path) ? 16 / 9 : docRatio);
    const compare = gallery && album.comparing();
    const curtain = compare && album.curtain();
    const plan = compare
      ? compareLayout(width, available, tileAspect(paths[0]), tileAspect(paths[1]), curtain)
      : (gallery ? tiles : arrange)(width, available, paths.map(tileAspect));
    height = plan.height;
    positions.clear();
    grid.classList.toggle("can-resize", !albumMode && !zoom && !filter.value);
    grid.classList.toggle("is-curtain", curtain);
    empty.hidden = paths.length > 0;
    grid.classList.toggle("is-zoomed", !!zoom);
    grid.dataset.canSwipeBack = zoom || (albumMode && (album.comparing() || album.inside()))
      ? "true"
      : "";
    // A sole search result still needs the same Quick Look affordance as any other tile.
    grid.classList.toggle("is-overview", !zoom && order.length > 1);
    for (const [path, pane] of panes) {
      pane.hidden = !visible.has(path);
      pane.inert = curtain && !pane.hidden;
      pane.classList.toggle("is-curtain-before", curtain && path === paths[0]);
      pane.classList.toggle("is-curtain-after", curtain && path === paths[1]);
      if (!pane.hidden) album.decorate(pane, path, gallery);
      if (pane.hidden)
        pane.querySelectorAll<HTMLMediaElement>("video,audio").forEach(m => m.pause());
      pane.classList.toggle("is-current", path === current);
    }
    if (curtain) {
      show(panes.get(paths[0])!);
      show(panes.get(paths[1])!);
      divider.show(plan.boxes[0], paths[0], paths[1], tileAspect);
    } else divider.hide();
    const manualView = !albumMode && manual.size > 0 && !zoom && !filter.value;
    paths.forEach((path, i) => {
      const pane = panes.get(path)!;
      const saved = manualView && manual.get(path);
      let box = plan.boxes[i];
      if (saved) {
        const ratio = aspect(path);
        const w = Math.min(saved.w * width, saved.h * height * ratio);
        box = {
          x: (saved.x + saved.w / 2) * width - w / 2,
          y: (saved.y + saved.h / 2) * height - w / ratio / 2,
          w,
          h: w / ratio,
        };
      }
      if (paths.length === 1 && !pane.classList.contains("is-media") && !saved)
        box = { x: 0, y: 0, w: width, h: height };
      positions.set(path, box);
      place(pane, box);
    });
    frameCanvas(manualView);
    if (switched) {
      if (albumMode) viewport.scrollTop = albumScroll;
      else camera.restore(canvasView);
      refresh();
    }
  }
  let resizeFrame = 0;
  new ResizeObserver(() => {
    // Switching toolbars changes the viewport itself. Write outside observer delivery.
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      stage.classList.add("is-resizing");
      layout();
      resizeFrame = requestAnimationFrame(() => stage.classList.remove("is-resizing"));
    });
  }).observe(viewport);
  function show(pane: HTMLElement) {
    const path = pane.dataset.path!;
    if (panes.get(path) !== pane) return;
    const view = pane.querySelector<HTMLElement>(".desk-document")!;
    if (view.dataset.loaded) return;
    view.dataset.loaded = "true";
    observer.unobserve(pane);
    view.replaceChildren();
    const controller = new AbortController();
    previews.set(pane, controller);
    const { signal } = controller;
    const request = pane.classList.contains("is-media")
      ? loadMedia({
        view,
        path,
        signal,
        anchor: pane,
        reload: () => {
          delete view.dataset.loaded;
          show(pane);
        },
      })
      : load(view, path, signal);
    void request.finally(() => {
      if (previews.get(pane) === controller) previews.delete(pane);
    });
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries)
      if (entry.isIntersecting && entry.target.isConnected) show(entry.target as HTMLElement);
  }, { root: viewport });
  function select(path: string) {
    const pane = panes.get(path)!;
    show(pane);
    if (path === current && Number(pane.style.zIndex) === topLayer) return;
    pane.style.zIndex = String(++topLayer);
    panes.get(current)?.classList.remove("is-current");
    current = path;
    pane.classList.add("is-current");
    refresh();
  }
  function browse(delta: number) {
    const paths = matches();
    if (!paths.length) return;
    zoom = paths[(paths.indexOf(zoom) + delta + paths.length) % paths.length];
    select(zoom);
    layout();
    camera.reset();
    panes.get(zoom)?.focus({ preventScroll: true });
    refresh();
  }
  function focus(path: string, peek = false) {
    const pane = panes.get(path);
    if (!pane) return;
    if (albumMode && !zoom && !peek && album.open(path)) return;
    if (!zoom) {
      select(path);
      overview = camera.snapshot();
      peekCover = albumMode && peek && pane.classList.contains("is-stack") ? path : "";
      zoom = path;
      layout();
      camera.reset();
    } else {
      current = peekCover || path;
      zoom = peekCover = "";
      layout();
      if (albumMode) viewport.scrollTop = overview.top;
      else camera.restore(overview);
    }
    panes.get(current)?.focus({ preventScroll: true });
    refresh();
  }
  grid.addEventListener("keydown", e => {
    if (e.isComposing || e.defaultPrevented || document.fullscreenElement) return;
    const target = e.target as HTMLElement | null;
    if (
      zoom && (e.key === "ArrowLeft" || e.key === "ArrowRight")
      && target && !target.closest("input,textarea,select,[contenteditable]")
      && target !== panes.get(zoom)
    ) {
      e.preventDefault();
      e.stopPropagation();
      browse(e.key === "ArrowRight" ? 1 : -1);
      return;
    }
    if (e.key !== "Escape") return;
    if (e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!cancelDrag()) {
      if (zoom) focus(zoom);
      else if (albumMode && album.comparing()) album.stopCompare();
      else if (albumMode && album.inside()) album.leave();
      else if (filter.value || albumMode && album.filtered()) {
        album.types.value = "0";
        filter.value = "";
        search();
      } else return;
    }
    e.stopPropagation();
    e.preventDefault();
  });
  window.addEventListener("cobun:swipe-back", event => {
    if (event.defaultPrevented || cancelMove || !grid.isConnected || !grid.offsetWidth) return;
    if (zoom) focus(zoom);
    else if (albumMode && album.comparing()) album.stopCompare();
    else if (albumMode && album.inside()) album.leave();
    else return;
    event.preventDefault();
  });
  function search() {
    zoom = peekCover = "";
    const results = matches();
    const first = results[0];
    if (first) current = first;
    camera.reset();
    layout();
    if (first && results.length === 1) show(panes.get(current)!);
    refresh();
  }
  filter.oninput = search;
  album.types.onchange = search;
  filter.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === "Escape" && filter.value) {
      e.stopPropagation();
      e.preventDefault();
      filter.value = "";
      search();
    } else if (e.key === "Enter") {
      const first = matches()[0];
      if (first) focus(first);
    }
  };
  function save(path: string, box: OutputRect) {
    manual.set(path, { x: box.x / width, y: box.y / height, w: box.w / width, h: box.h / height });
  }
  function free() {
    if (manual.size) return;
    for (const [path, box] of positions) save(path, box);
  }
  function drop(path: string, box: OutputRect) {
    free();
    save(path, box);
  }
  function swap(path: string, other: string) {
    const i = order.indexOf(path), j = order.indexOf(other);
    if (i >= 0 && j >= 0) [order[i], order[j]] = [order[j], order[i]];
  }
  function bind(pane: HTMLElement, path: string) {
    let moved = false;
    pane.addEventListener("click", e => {
      if (moved && e.detail) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
    pane.ondragstart = e => e.preventDefault();
    pane.addEventListener("click", e => {
      if (
        !albumMode || zoom || e.detail > 1 || !(e instanceof PointerEvent)
        || e.pointerType !== "touch"
      ) return;
      if (!(e.target as Element).closest("button,input,a,select,audio,.player-controls"))
        focus(path);
    });
    pane.ondblclick = e => {
      if (
        !albumMode && !moved
        && !(e.target as Element).closest("button,input,a,select,audio,iframe,.output-corner")
      ) focus(path);
    };
    pane.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0 || e.ctrlKey) return;
      cancelDrag();
      moved = false;
      const target = e.target as Element;
      if (target.closest(".album-member,.preview-retry,.output-cite")) return;
      select(path);
      if (target.closest("button,input,a,select,textarea,summary,audio,.player-controls")) return;
      if (albumMode && !zoom && pane.classList.contains("is-stack")) {
        if (e.pointerType === "touch") return;
        e.preventDefault();
        pane.focus({ preventScroll: true });
        album.drag(pane, e, () => focus(path));
        return;
      }
      if (albumMode && !zoom && (order.length > 1 || pane.classList.contains("is-media"))) {
        if (e.pointerType !== "touch") e.preventDefault();
        pane.focus({ preventScroll: true });
        if (e.pointerType === "touch") return;
        album.drag(pane, e, () => focus(path));
        return;
      }
      if (
        target.closest(".desk-document") && !pane.classList.contains("is-media")
        && !target.closest(".output-placeholder")
      ) return;
      pane.focus({ preventScroll: true });
      const canMoveCanvas = !albumMode && !zoom && !filter.value
        && (order.length >= 2 || pane.classList.contains("is-media"))
        && !(e.pointerType === "touch" && !target.closest(".output-corner,.output-caption")
          && !(manual.size && pane.classList.contains("is-media")));
      if (!canMoveCanvas) {
        if (e.pointerType === "touch") return;
        pane.setPointerCapture(e.pointerId);
        const stopCiteDrag = () => {
          cancelMove = undefined;
          composerDrop.cancel();
          pane.onpointermove =
            pane.onpointerup =
            pane.onlostpointercapture =
            pane.onpointercancel =
              null;
          if (pane.hasPointerCapture(e.pointerId)) pane.releasePointerCapture(e.pointerId);
          flushMeasurements();
        };
        cancelMove = stopCiteDrag;
        pane.onlostpointercapture = pane.onpointercancel = p => {
          if (p.pointerId === e.pointerId) stopCiteDrag();
        };
        pane.onpointermove = p => {
          if (p.pointerId !== e.pointerId || !(p.buttons & 1)) return;
          if (!moved && Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) < 5) return;
          moved = true;
          composerDrop.update(path, p.clientX, p.clientY);
        };
        pane.onpointerup = p => {
          if (p.pointerId !== e.pointerId) return;
          if (moved) composerDrop.finish(path, p.clientX, p.clientY);
          stopCiteDrag();
        };
        return;
      }
      pane.setPointerCapture(e.pointerId);
      const start = positions.get(path)!;
      const corner = target.closest<HTMLElement>(".output-corner")?.dataset.corner;
      let next = start;
      let over: HTMLElement | null = null;
      let skipCommit = false;
      function end() {
        cancelMove = undefined;
        composerDrop.cancel();
        pane.classList.remove("is-moving");
        over?.classList.remove("drop-target");
        pane.onpointermove =
          pane.onpointerup =
          pane.onlostpointercapture =
          pane.onpointercancel =
            null;
        if (pane.hasPointerCapture(e.pointerId)) pane.releasePointerCapture(e.pointerId);
        if (moved && !skipCommit) layout();
        else flushMeasurements();
      }
      cancelMove = end;
      pane.onlostpointercapture = pane.onpointercancel = p => {
        if (p.pointerId === e.pointerId) end();
      };
      pane.onpointermove = p => {
        if (p.pointerId !== e.pointerId || !(p.buttons & 1)) return;
        const dx = p.clientX - e.clientX, dy = p.clientY - e.clientY;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        if (!moved) {
          moved = true;
          pane.classList.add("is-moving");
        }
        if (!corner) {
          const external = composerDrop.update(path, p.clientX, p.clientY);
          if (external.outside) {
            over?.classList.remove("drop-target");
            over = null;
            place(pane, start);
            pane.classList.remove("is-moving");
            return;
          }
          pane.classList.add("is-moving");
        }
        const x = dx / camera.scale(), y = dy / camera.scale();
        next = corner
          ? resize(start, corner, x, y, width, height)
          : { ...start, x: start.x + x, y: start.y + y };
        place(pane, next);
        if (!manual.size && !corner && camera.scale() >= 1) {
          over?.classList.remove("drop-target");
          over =
            document.elementsFromPoint(p.clientX, p.clientY).find(el =>
              el !== pane && el.matches(".output-pane") && stage.contains(el)
            ) as HTMLElement || null;
          over?.classList.add("drop-target");
        }
      };
      pane.onpointerup = p => {
        if (p.pointerId !== e.pointerId) return;
        if (moved) {
          const cited = !corner && composerDrop.finish(path, p.clientX, p.clientY);
          const wasOutside = !corner && composerDrop.outsideWorkbench(p.clientX, p.clientY);
          if (cited || wasOutside) {
            skipCommit = true;
            place(pane, start);
            end();
            return;
          }
          if (!manual.size && !corner && over) swap(path, over.dataset.path!);
          else drop(path, next);
        }
        end();
        if (moved) refresh();
      };
    };
    pane.onkeydown = e => {
      if (e.target !== pane || e.isComposing) return;
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        if (!e.repeat) focus(path, e.key === " ");
        return;
      }
      const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
      const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
      if (zoom && dx) {
        e.preventDefault();
        browse(dx);
        return;
      }
      if (zoom || !(dx || dy)) return;
      e.preventDefault();
      const paths = matches();
      const other = paths[(paths.indexOf(path) + dx + dy + paths.length) % paths.length];
      if (!albumMode && e.altKey && !filter.value) {
        if (manual.size || e.shiftKey) {
          const box = positions.get(path)!;
          drop(
            path,
            fit(
              e.shiftKey
                ? { ...box, w: box.w + 16 * (dx - dy) }
                : { ...box, x: box.x + dx * 12, y: box.y + dy * 12 },
              width,
              height,
              aspect(path),
            ),
          );
        } else swap(path, other);
        layout();
        refresh();
      } else panes.get(other)?.focus();
    };
  }
  function mount(path: string) {
    const pane = node("section", null, "output-pane");
    const name = path.split("/").pop() || path;
    pane.tabIndex = 0;
    pane.dataset.path = path;
    pane.setAttribute("aria-label", path);
    pane.setAttribute("aria-keyshortcuts", "Space Enter");
    const media = /\.(png|webp|jpe?g|gif|mp4|webm|mov)$/i.test(path);
    pane.classList.toggle("is-media", media);
    const view = node("div", null, "desk-document");
    const placeholder = node("div", null, "output-placeholder");
    placeholder.append(mark(path), node("span", name));
    view.append(placeholder);
    const caption = node("span", name, "output-caption");
    caption.title = path;
    const citeBtn = node("button", null, "output-cite");
    citeBtn.type = "button";
    citeBtn.title = t("Cite in chat", "引用到对话", "引用至對話");
    citeBtn.setAttribute("aria-label", citeBtn.title + " · " + name);
    citeBtn.onclick = e => {
      e.stopPropagation();
      select(path);
      cite(path);
    };
    citeBtn.innerHTML =
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.2 4.2 15.3 8.3 11.2 12.4M14.6 8.3H8A3.3 3.3 0 0 0 4.7 11.6v3.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const enlarge = node("button", null, "output-enlarge");
    enlarge.type = "button";
    enlarge.title = t("Quick look", "放大预览", "放大預覽");
    enlarge.setAttribute("aria-label", enlarge.title + " · " + name);
    enlarge.onclick = () => focus(path);
    enlarge.innerHTML =
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 8V3H8M12 3H17V8M17 12V17H12M8 17H3V12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    pane.append(view);
    if (media) {
      const tools = node("div", null, "output-media-tools");
      tools.append(caption, citeBtn, enlarge);
      pane.append(tools);
    } else pane.append(caption, citeBtn, enlarge);
    for (const direction of ["nw", "ne", "sw", "se"]) {
      const corner = node("span", null, "output-corner");
      corner.dataset.corner = direction;
      corner.title = t("Resize", "调整大小", "調整大小");
      pane.append(corner);
    }
    album.mount(pane, path);
    pane.addEventListener("contextmenu", event => {
      if (grid.classList.contains("is-album")) return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
      pane.focus({ preventScroll: true });
      const items: { label: string; run: () => void; shortcut?: string }[] = [
        {
          label: zoom
            ? t("Overview", "返回总览", "返回總覽")
            : t("Quick look", "快速预览", "快速預覽"),
          shortcut: zoom ? "Esc" : t("Space", "空格", "空白鍵"),
          run: () => focus(path),
        },
      ];
      if (zoom && matches().length > 1) {
        items.push(
          { label: t("Previous", "上一个", "上一個"), shortcut: "←", run: () => browse(-1) },
          { label: t("Next", "下一个", "下一個"), shortcut: "→", run: () => browse(1) },
        );
      }
      items.push({
        label: t("Cite in chat", "引用到对话", "引用至對話"),
        run: () => cite(path),
      });
      popup(pane, event, items);
    });
    pane.onfocus = () => select(path);
    bind(pane, path);
    stage.append(pane);
    panes.set(path, pane);
    if (media) observer.observe(pane);
  }
  function remove(path: string) {
    const pane = panes.get(path)!;
    previews.get(pane)?.abort();
    previews.delete(pane);
    observer.unobserve(pane);
    pane.querySelectorAll<HTMLMediaElement>("video,audio").forEach(el => el.pause());
    pane.remove();
    panes.delete(path);
    ratios.delete(path);
    positions.delete(path);
    manual.delete(path);
  }
  return {
    grid,
    cancelDrag,
    current: () => current,
    paths: () => panes.keys(),
    measured(path: string, ratio: number) {
      if (panes.has(path) && ratio > 0 && Number.isFinite(ratio) && ratios.get(path) !== ratio) {
        ratios.set(path, ratio);
        pendingMeasurement = true;
        flushMeasurements();
      }
    },
    summary() {
      if (zoom || order.length < 2) return null;
      const title = t("Outputs", "产物", "產物");
      if (albumMode && album.inside()) {
        const count = String(album.groupSize());
        return { title, count, tip: album.groupName() + " · " + count };
      }
      if (filter.value || (albumMode && album.filtered())) {
        const count = matches().length + " / " + order.length;
        return { title, count, tip: t("Matching outputs", "匹配产物", "符合產物") + " · " + count };
      }
      const count = String(order.length);
      return { title, count, tip: title + " · " + count };
    },
    actions() {
      if (zoom) return [];
      if (filter.value || (order.length < 2 && !manual.size)) return [];
      if (albumMode && (album.inside() || album.filtered())) return [];
      // Keep the same three targets in both layouts, even in a narrow sidebar.
      return [
        {
          label: t("Free placement", "自由摆放", "自由擺放"),
          icon: "move",
          active: !albumMode && manual.size > 0,
          run: () => {
            if (albumMode) {
              forced = false;
              layout();
            }
            free();
            frameCanvas(true);
            refresh();
          },
        },
        {
          label: t("Arrange automatically", "自动整理", "自動整理"),
          icon: "arrange",
          active: !albumMode && !manual.size,
          run: () => {
            manual.clear();
            forced = compact ? false : undefined;
            order = [...originalOrder];
            // Let layout capture the album scroll offset before resetting the canvas.
            if (albumMode) {
              canvasView = { scale: 1, left: 0, top: 0 };
              layout();
            } else {
              camera.reset();
              layout();
              refresh();
            }
          },
        },
        {
          label: t("Groups", "分组", "群組"),
          icon: "album",
          active: albumMode,
          run: () => {
            if (albumMode) return;
            forced = true;
            album.types.value = "0";
            layout();
          },
        },
      ];
    },
    reconcile(source: AlbumSource) {
      if (album.sync(source) && albumMode && !zoom) {
        layout();
        refresh();
      }
    },
    sync(source: AlbumSource, invalidate: (path: string) => boolean) {
      cancelDrag();
      album.sync(source);
      const paths = source.paths;
      const next = new Set(paths);
      for (const path of panes.keys()) if (!next.has(path) || invalidate(path)) remove(path);
      if (!next.has(zoom)) zoom = peekCover = "";
      if (!next.has(current)) current = paths[0] || "";
      originalOrder = paths;
      const previous = new Set(order);
      order = [...paths.filter(p => !previous.has(p)), ...order.filter(p => next.has(p))];
      if (!paths.length) camera.reset();
      for (const path of paths) if (!panes.has(path)) mount(path);
      filter.hidden = paths.length < 5;
      if (paths.length < 20) album.types.value = "0";
      if (filter.hidden) filter.value = "";
      layout();
      refresh();
      if (current) show(panes.get(current)!);
    },
    clear() {
      cancelDrag();
      cancelAnimationFrame(measureFrame);
      measureFrame = 0;
      pendingMeasurement = false;
      for (const path of panes.keys()) remove(path);
      originalOrder = order = [];
      camera.reset();
      album.clear();
      divider.reset();
      forced = undefined;
      compact = albumMode = false;
      canvasView = camera.snapshot();
      albumScroll = 0;
      topLayer = 0;
      filter.value =
        zoom =
        peekCover =
        current =
          "";
      grid.remove();
    },
  };
}
