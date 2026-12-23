/** Pan in paper coordinates and zoom about the center of the viewport. */
export function bindOutputViewport(
  view: HTMLElement,
  stage: HTMLElement,
  onScale: (value: number) => void,
) {
  const document = view.ownerDocument;
  const paper = document.createElement("div");
  paper.className = "output-paper";
  stage.replaceWith(paper);
  paper.append(stage);
  let scale = 1, width = 0, height = 0, viewportHeight = 0;
  // Native scrolling handles two-finger translation. Extend the scroll area
  // around the contents, keeping paper coordinates independent of its origin.
  let originX = 0, originY = 0;
  let minX = 0, minY = 0, maxX = 0, maxY = 0;
  let roaming = false;
  const touch = document.defaultView?.matchMedia("(any-pointer: coarse)");
  let touchPadding = false;
  const snapshot = () => ({
    scale,
    left: view.scrollLeft - originX,
    top: view.scrollTop - originY,
  });
  function paint(left: number, top: number) {
    // Native touch scrolling needs room before contact. A pointer drag can add it on demand.
    const extra = roaming || touchPadding || minX < 0 || minY < 0 || maxX > width || maxY > height;
    const padX = extra ? Math.max(0, view.clientWidth - 32) : 0;
    const padY = extra ? Math.max(0, view.clientHeight - 32) : 0;
    // Scroll offsets round to whole pixels in WebKit. Keep the fraction
    // on the stage so small slider movements do not shift the center.
    originX = padX - Math.floor(minX * scale) + (Math.round(left) - left);
    originY = padY - Math.floor(minY * scale) + (Math.round(top) - top);
    paper.style.width = originX + Math.ceil(maxX * scale) + padX + 12 + "px";
    paper.style.height = originY + Math.ceil(maxY * scale) + padY + 12 + "px";
    stage.style.left = originX + 6 + "px";
    stage.style.top = originY + 6 + "px";
    stage.style.transform = "scale(" + scale + ")";
    stage.style.setProperty("--output-scale", String(scale));
    view.scrollTo(Math.round(originX + left), Math.round(originY + top));
    onScale(scale);
  }
  function zoom(next: number) {
    if (!width || !height || !Number.isFinite(next) || document.fullscreenElement) return;
    next = Math.max(.25, Math.min(4, next));
    if (next === scale) return;
    const { left, top } = snapshot();
    const change = next / scale - 1;
    const px = left + (view.clientWidth - 12) / 2;
    const py = top + (view.clientHeight - 12) / 2;
    scale = next;
    roaming = true;
    paint(left + px * change, top + py * change);
  }
  function reset() {
    scale = 1;
    roaming = false;
    paint(0, 0);
  }
  // Keep browser pinch gestures from scaling the surrounding workspace.
  for (const name of ["gesturestart", "gesturechange"]) {
    view.addEventListener(name, event => event.preventDefault(), { passive: false });
  }
  view.addEventListener("wheel", event => {
    if (event.ctrlKey) event.preventDefault();
  }, { passive: false });
  view.addEventListener("keydown", e => {
    if (
      e.ctrlKey || e.metaKey || e.altKey || e.isComposing
      || !(e.target as HTMLElement).matches(".output-pane,.output-viewport")
    ) return;
    if (view.closest(".is-album") || !["+", "=", "-", "0"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "0") reset();
    else zoom(scale * (e.key === "-" ? .8 : 1.25));
  });
  view.addEventListener("dblclick", e => {
    if (!view.closest(".is-album") && !(e.target as Element).closest(".output-pane")) reset();
  });
  // macOS delivers its accessibility three-finger drag as a primary pointer drag.
  view.addEventListener("pointerdown", e => {
    if (
      !e.isPrimary || e.pointerType === "touch" || document.fullscreenElement
      || view.closest(".is-album")
    ) return;
    if (e.button !== 1 && (e.button !== 0 || (e.target as Element).closest(".output-pane"))) return;
    e.preventDefault();
    if (!roaming) {
      const { left, top } = snapshot();
      roaming = true;
      paint(left, top);
    }
    view.setPointerCapture(e.pointerId);
    const left = view.scrollLeft, top = view.scrollTop;
    view.classList.add("is-panning");
    view.onpointermove = p => {
      if (p.pointerId === e.pointerId)
        view.scrollTo(left + e.clientX - p.clientX, top + e.clientY - p.clientY);
    };
    view.onlostpointercapture = () => {
      view.classList.remove("is-panning");
      view.onpointermove = view.onlostpointercapture = null;
    };
  });
  return {
    scale: () => scale,
    zoom,
    reset,
    size(
      w: number,
      h: number,
      freeBoxes?: Iterable<{ x: number; y: number; w: number; h: number }>,
    ) {
      let x1 = 0, y1 = 0, x2 = w, y2 = h;
      // Equal-width tiles can land a fraction below zero after fitting aspect ratios.
      // Rounding that to -1 would introduce a whole viewport of scrollable space.
      const tolerance = Number.EPSILON * Math.max(w, h) * 8;
      for (const box of freeBoxes ?? []) {
        x1 = Math.min(x1, Math.floor(box.x + tolerance));
        y1 = Math.min(y1, Math.floor(box.y + tolerance));
        x2 = Math.max(x2, Math.ceil(box.x + box.w - tolerance));
        y2 = Math.max(y2, Math.ceil(box.y + box.h - tolerance));
      }
      const vh = view.clientHeight;
      const pad = !!touch?.matches && !!freeBoxes;
      if (
        touchPadding === pad && width === w && height === h && viewportHeight === vh
        && x1 === minX && y1 === minY && x2 === maxX && y2 === maxY
      ) return;
      let { left, top } = snapshot();
      if ((roaming || touchPadding) && width && height) {
        left = (left + width / 2) * w / width - w / 2;
        top = (top + viewportHeight / 2) * h / height - vh / 2;
      }
      touchPadding = pad;
      minX = x1;
      minY = y1;
      maxX = x2;
      maxY = y2;
      viewportHeight = vh;
      width = w;
      height = h;
      stage.style.width = w + "px";
      stage.style.height = h + "px";
      paint(left, top);
    },
    snapshot,
    restore(saved: { scale: number; left: number; top: number }) {
      scale = saved.scale;
      roaming = scale !== 1 || saved.left !== 0 || saved.top !== 0;
      paint(saved.left, saved.top);
    },
  };
}
