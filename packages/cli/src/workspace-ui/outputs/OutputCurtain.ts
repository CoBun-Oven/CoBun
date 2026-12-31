import type { AlbumControls } from "./OutputAlbum.js";
import type { OutputRect } from "./OutputLayout.js";

/** Keep pointer capture, keyboard controls and the two image masks on one divider. */
export function bindOutputCurtain(
  stage: HTMLElement,
  { node, t }: Pick<AlbumControls, "node" | "t">,
) {
  const curtainLayer = node("div", null, "album-curtain");
  curtainLayer.hidden = true;
  const curtainLine = node("div", null, "album-curtain-line");
  const curtainHandle = node("div", null, "album-curtain-handle");
  curtainHandle.setAttribute("role", "slider");
  curtainHandle.setAttribute("aria-valuemin", "0");
  curtainHandle.setAttribute("aria-valuemax", "100");
  curtainHandle.setAttribute("aria-valuenow", "50");
  curtainHandle.setAttribute("aria-label", t("Comparison divider", "对比分割线", "對比分割線"));
  curtainHandle.tabIndex = 0;
  curtainHandle.innerHTML =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.75 4.75 2.5 8l3.25 3.25M10.25 4.75 13.5 8l-3.25 3.25"/></svg>';
  const curtainBefore = node("span", null, "album-curtain-tag is-before");
  const curtainAfter = node("span", null, "album-curtain-tag is-after");
  curtainLayer.append(curtainBefore, curtainAfter, curtainLine, curtainHandle);
  stage.append(curtainLayer);
  let curtainSplit = 50, width = 0, height = 0;
  let cancel: (() => void) | undefined;
  function setCurtainSplit(percent: number) {
    curtainSplit = Math.max(0, Math.min(100, percent));
    curtainBefore.hidden = height < 88 || width * curtainSplit / 100 < 62;
    curtainAfter.hidden = height < 88 || width * (100 - curtainSplit) / 100 < 62;
    stage.style.setProperty("--curtain-split", curtainSplit.toFixed(2) + "%");
    curtainHandle.setAttribute("aria-valuenow", String(Math.round(curtainSplit)));
  }
  curtainLayer.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    cancel?.();
    curtainHandle.focus({ preventScroll: true });
    curtainLayer.setPointerCapture(e.pointerId);
    curtainLayer.classList.add("is-dragging");
    const move = (ev: PointerEvent) => {
      const rect = curtainLayer.getBoundingClientRect();
      if (rect.width > 0) setCurtainSplit(((ev.clientX - rect.left) / rect.width) * 100);
    };
    move(e);
    curtainLayer.onpointermove = ev => {
      if (ev.pointerId === e.pointerId) move(ev);
    };
    cancel = () => {
      cancel = undefined;
      curtainLayer.onpointermove =
        curtainLayer.onpointerup =
        curtainLayer.onpointercancel =
        curtainLayer.onlostpointercapture =
          null;
      curtainLayer.classList.remove("is-dragging");
      if (curtainLayer.hasPointerCapture(e.pointerId))
        curtainLayer.releasePointerCapture(e.pointerId);
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      if (ev.type === "pointerup") move(ev);
      cancel?.();
    };
    curtainLayer.onpointerup =
      curtainLayer.onpointercancel =
      curtainLayer.onlostpointercapture =
        finish;
  };
  curtainLayer.ondblclick = e => {
    e.stopPropagation();
    setCurtainSplit(50);
  };
  curtainHandle.onkeydown = e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const step = e.shiftKey ? 1 : 5;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      setCurtainSplit(curtainSplit - step);
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      setCurtainSplit(curtainSplit + step);
    } else if (e.key === "Home") {
      e.preventDefault();
      setCurtainSplit(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setCurtainSplit(100);
    }
  };
  function hide() {
    cancel?.();
    curtainLayer.hidden = true;
  }
  return {
    show(box: OutputRect, before: string, after: string, aspect: (path: string) => number) {
      width = box.w;
      height = box.h;
      curtainLayer.hidden = false;
      curtainLayer.style.left = box.x + "px";
      curtainLayer.style.top = box.y + "px";
      curtainLayer.style.width = width + "px";
      curtainLayer.style.height = box.h + "px";
      curtainBefore.textContent = before.split("/").pop() || before;
      curtainAfter.textContent = after.split("/").pop() || after;
      // Align both labels inside the shared image area, clear of the letterbox edge.
      const overlap = Math.min(height, width / Math.max(aspect(before), aspect(after)));
      curtainLayer.style.setProperty(
        "--label-top",
        (overlap >= 88 ? (height - overlap) / 2 : 0) + 8 + "px",
      );
      setCurtainSplit(curtainSplit);
    },
    hide,
    reset() {
      hide();
      setCurtainSplit(50);
    },
    cancelDrag() {
      if (!cancel) return false;
      cancel();
      return true;
    },
  };
}
