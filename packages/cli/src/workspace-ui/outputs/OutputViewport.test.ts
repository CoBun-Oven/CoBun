import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { bindOutputViewport } from "./OutputViewport.js";

function fixture(touch = false) {
  const paper = { style: {}, append() {} };
  const ownerDocument = {
    defaultView: { matchMedia: () => ({ matches: touch }) },
    createElement: () => paper,
    fullscreenElement: null as object | null,
  };
  const view = Object.assign(new EventTarget(), {
    ownerDocument,
    clientWidth: 412,
    clientHeight: 312,
    scrollLeft: 0,
    scrollTop: 0,
    classList: { toggle() {} },
    scrollTo(x: number, y: number) {
      this.scrollLeft = Math.max(0, x);
      this.scrollTop = Math.max(0, y);
    },
  });
  const stage = {
    replaceWith() {},
    style: { setProperty() {} },
  };
  const updates: number[] = [];
  const camera = bindOutputViewport(
    view as unknown as HTMLElement,
    stage as unknown as HTMLElement,
    scale => updates.push(scale),
  );
  camera.size(400, 300);
  return { camera, view, ownerDocument, updates };
}

describe("output viewport", () => {
  it("allows scrolling around free placements before zoom and restores an unpadded album", () => {
    const { camera, view } = fixture(true);
    const box = { x: 60, y: 60, w: 80, h: 80 };
    camera.size(400, 300, [box]);
    expect(camera.snapshot()).toEqual({ scale: 1, left: 0, top: 0 });
    expect(view.scrollLeft).toBeGreaterThan(0);
    expect(view.scrollTop).toBeGreaterThan(0);
    view.scrollTo(view.scrollLeft - 18, view.scrollTop + 16);
    expect(camera.snapshot()).toEqual({ scale: 1, left: -18, top: 16 });
    camera.reset();
    camera.size(400, 300);
    expect(view.scrollLeft).toBe(0);
    expect(view.scrollTop).toBe(0);
  });

  it("avoids shifting focus into empty paper on a pointer-only desktop", () => {
    const { camera, view } = fixture();
    const drift = Number.EPSILON * 400;
    const box = { x: -drift, y: -drift, w: 400 + 2 * drift, h: 300 + 2 * drift };
    camera.size(400, 300, [box]);
    expect(view.scrollLeft).toBe(0);
    expect(view.scrollTop).toBe(0);
    camera.size(400, 300, [{ ...box, x: -.25 }]);
    expect(view.scrollLeft).toBeGreaterThan(0);
  });

  it("keeps the center fixed through slider changes and restores the indicator", () => {
    const { camera, updates } = fixture();
    camera.zoom(2);
    camera.zoom(3);
    const saved = camera.snapshot();
    expect(saved).toEqual({ scale: 3, left: 400, top: 300 });
    camera.reset();
    expect(camera.snapshot()).toEqual({ scale: 1, left: 0, top: 0 });
    camera.restore(saved);
    expect(camera.snapshot()).toEqual(saved);
    expect(updates).toEqual([1, 2, 3, 1, 3]);
  });

  it("retains the center below 100% while expanding the paper around a moved item", () => {
    const { camera } = fixture();
    camera.zoom(.5);
    expect(camera.snapshot()).toEqual({ scale: .5, left: -100, top: -75 });
    camera.size(400, 300, [{ x: -90, y: -70, w: 150, h: 90 }]);
    expect(camera.snapshot()).toEqual({ scale: .5, left: -100, top: -75 });
    camera.zoom(1);
    expect(camera.snapshot()).toEqual({ scale: 1, left: 0, top: 0 });
  });

  it("ignores legacy pinch events, nonfinite values and fullscreen changes", () => {
    const { camera, view, ownerDocument } = fixture();
    view.dispatchEvent(
      new CustomEvent("cobun:canvas-pinch", { detail: { x: 106, y: 86, delta: 1 } }),
    );
    expect(camera.scale()).toBe(1);
    camera.zoom(20);
    expect(camera.scale()).toBe(4);
    camera.zoom(-1);
    camera.zoom(NaN);
    expect(camera.scale()).toBe(.25);
    ownerDocument.fullscreenElement = {};
    camera.zoom(1);
    expect(camera.scale()).toBe(.25);
  });
});
