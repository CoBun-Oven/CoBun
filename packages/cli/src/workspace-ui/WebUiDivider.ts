export interface DividerJellySpec {
  edgeX: number;
  clientX: number;
  clientY: number;
  dir: -1 | 1;
  progress: number;
  detached: boolean;
  tone: "collapse" | "expand";
  icon?: "left" | "right" | "expand";
}

export interface DividerJellyController {
  pull: (spec: DividerJellySpec) => void;
  hide: (committed?: boolean) => void;
}

/** Both workspace dividers keep the original grab offset, local highlight, and 2D liquid-glass metaball jelly. */
export function bindWorkspaceDivider(
  handle: HTMLElement,
  container: HTMLElement,
  resizingClass: string,
  move: (x: number, y: number, jelly: DividerJellyController) => boolean | void,
  commit?: () => void,
) {
  let drag: { id: number; offset: number } | null = null;

  let stageEl: HTMLDivElement | null = null;
  let glassEl: HTMLDivElement | null = null;
  let svgEl: SVGSVGElement | null = null;
  let clipPathEl: SVGPathElement | null = null;
  let bevelPathEl: SVGPathElement | null = null;
  let rimPathEl: SVGPathElement | null = null;
  let specEl: SVGEllipseElement | null = null;
  let causticEl: SVGEllipseElement | null = null;
  let jellyUid = 0;

  let jellyMode: "idle" | "tethered" | "detached" = "idle";
  let jellyRaf = 0;
  let curX = 0;
  let curY = 0;
  let anchorY = 0;
  let curRx = 12;
  let curRy = 12;
  let vx = 0;
  let vy = 0;
  let vrx = 0;
  let vry = 0;
  let targetX = 0;
  let targetY = 0;
  let targetRx = 12;
  let targetRy = 12;
  let lastEdgeX = 0;
  let lastDir: -1 | 1 = -1;
  let lastBoxX = 0;
  let lastBoxY = 0;
  let lastBoxW = 0;

  const reducedMotion = () =>
    typeof window !== "undefined"
    && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

  const createSvgEl = <K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] =>
    document.createElementNS("http://www.w3.org/2000/svg", tag);

  const buildJellyElements = (tone: "collapse" | "expand") => {
    jellyUid += 1;
    const idPrefix = `cbj-${jellyUid}-${Math.floor(Math.random() * 1e5)}`;
    const clipId = `${idPrefix}-clip`;
    const rimGradId = `${idPrefix}-rim`;
    const specGradId = `${idPrefix}-spec`;
    const causticGradId = `${idPrefix}-caustic`;

    stageEl = document.createElement("div");
    stageEl.className = "divider-jelly-stage";
    stageEl.dataset.tone = tone;
    stageEl.setAttribute("aria-hidden", "true");

    glassEl = document.createElement("div");
    glassEl.className = "divider-jelly";
    glassEl.dataset.tone = tone;
    glassEl.dataset.state = "tethered";

    stageEl.append(glassEl);

    if (typeof document.createElementNS === "function") {
      svgEl = createSvgEl("svg");
      svgEl.setAttribute("class", "divider-jelly-optics");
      svgEl.setAttribute("aria-hidden", "true");

      const defs = createSvgEl("defs");

      const cp = createSvgEl("clipPath");
      cp.setAttribute("id", clipId);
      clipPathEl = createSvgEl("path");
      cp.append(clipPathEl);

      const rimGrad = createSvgEl("linearGradient");
      rimGrad.setAttribute("id", rimGradId);
      rimGrad.setAttribute("x1", "12%");
      rimGrad.setAttribute("y1", "4%");
      rimGrad.setAttribute("x2", "88%");
      rimGrad.setAttribute("y2", "96%");
      const r1 = createSvgEl("stop");
      r1.setAttribute("offset", "0%");
      r1.setAttribute("class", "jelly-rim-stop-hi");
      const r2 = createSvgEl("stop");
      r2.setAttribute("offset", "48%");
      r2.setAttribute("class", "jelly-rim-stop-mid");
      const r3 = createSvgEl("stop");
      r3.setAttribute("offset", "100%");
      r3.setAttribute("class", "jelly-rim-stop-lo");
      rimGrad.append(r1, r2, r3);

      const specGrad = createSvgEl("radialGradient");
      specGrad.setAttribute("id", specGradId);
      specGrad.setAttribute("cx", "42%");
      specGrad.setAttribute("cy", "30%");
      specGrad.setAttribute("r", "68%");
      const s1 = createSvgEl("stop");
      s1.setAttribute("offset", "0%");
      s1.setAttribute("class", "jelly-spec-stop-a");
      const s2 = createSvgEl("stop");
      s2.setAttribute("offset", "100%");
      s2.setAttribute("class", "jelly-spec-stop-b");
      specGrad.append(s1, s2);

      const causticGrad = createSvgEl("radialGradient");
      causticGrad.setAttribute("id", causticGradId);
      causticGrad.setAttribute("cx", "55%");
      causticGrad.setAttribute("cy", "65%");
      causticGrad.setAttribute("r", "65%");
      const c1 = createSvgEl("stop");
      c1.setAttribute("offset", "0%");
      c1.setAttribute("class", "jelly-caustic-stop-a");
      const c2 = createSvgEl("stop");
      c2.setAttribute("offset", "100%");
      c2.setAttribute("class", "jelly-caustic-stop-b");
      causticGrad.append(c1, c2);

      defs.append(cp, rimGrad, specGrad, causticGrad);

      const clippedGroup = createSvgEl("g");
      clippedGroup.setAttribute("clip-path", `url(#${clipId})`);

      bevelPathEl = createSvgEl("path");
      bevelPathEl.setAttribute("class", "divider-jelly-bevel");
      bevelPathEl.setAttribute("fill", "none");

      specEl = createSvgEl("ellipse");
      specEl.setAttribute("fill", `url(#${specGradId})`);

      causticEl = createSvgEl("ellipse");
      causticEl.setAttribute("fill", `url(#${causticGradId})`);

      clippedGroup.append(bevelPathEl, causticEl, specEl);

      rimPathEl = createSvgEl("path");
      rimPathEl.setAttribute("class", "divider-jelly-rim");
      rimPathEl.setAttribute("fill", "none");
      rimPathEl.setAttribute("stroke", `url(#${rimGradId})`);

      svgEl.append(defs, clippedGroup, rimPathEl);
      stageEl.append(svgEl);
    }

    document.body.append(stageEl);
  };

  const paintJelly = () => {
    if (!stageEl || !glassEl) return;
    const detached = jellyMode === "detached";
    const speed = !reducedMotion() ? Math.hypot(vx, vy) : 0;
    const angle = speed > 0.35 ? Math.atan2(vy, vx) : 0;
    const stretch = speed > 0.35 ? Math.min(0.24, speed * (detached ? 0.012 : 0.007)) : 0;
    const rx = Math.max(8, curRx * (1 + stretch));
    const ry = Math.max(8, curRy / (1 + stretch * 0.68));
    const r = Math.max(9, (curRx + curRy) * 0.5);

    const pad = 16;
    let minX = curX - rx - pad;
    let maxX = curX + rx + pad;
    let minY = curY - ry - pad;
    let maxY = curY + ry + pad;

    let openPath: string;
    let closedPath: string;

    if (detached) {
      const boxX = Math.floor(minX);
      const boxY = Math.floor(minY);
      const boxW = Math.max(32, Math.ceil(maxX - boxX));
      const boxH = Math.max(32, Math.ceil(maxY - boxY));
      lastBoxX = boxX;
      lastBoxY = boxY;
      lastBoxW = boxW;

      const cx = curX - boxX;
      const cy = curY - boxY;
      const deg = (angle * 180) / Math.PI;
      const ux = rx * Math.cos(angle);
      const uy = rx * Math.sin(angle);
      const x1 = cx - ux;
      const y1 = cy - uy;
      const x2 = cx + ux;
      const y2 = cy + uy;
      closedPath = `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${rx.toFixed(2)} ${ry.toFixed(2)} ${
        deg.toFixed(2)
      } 1 1 ${x2.toFixed(2)} ${y2.toFixed(2)} A ${rx.toFixed(2)} ${ry.toFixed(2)} ${
        deg.toFixed(2)
      } 1 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
      openPath = closedPath;

      stageEl.style.width = `${boxW}px`;
      stageEl.style.height = `${boxH}px`;
      stageEl.style.transform = `translate3d(${boxX}px,${boxY}px,0)`;
      if (svgEl) svgEl.setAttribute("viewBox", `0 0 ${boxW} ${boxH}`);
      if (specEl) {
        specEl.setAttribute("cx", (cx - rx * 0.16).toFixed(2));
        specEl.setAttribute("cy", (cy - ry * 0.44).toFixed(2));
        specEl.setAttribute("rx", (rx * 0.48).toFixed(2));
        specEl.setAttribute("ry", (ry * 0.22).toFixed(2));
      }
      if (causticEl) {
        causticEl.setAttribute("cx", (cx + rx * 0.14).toFixed(2));
        causticEl.setAttribute("cy", (cy + ry * 0.46).toFixed(2));
        causticEl.setAttribute("rx", (rx * 0.44).toFixed(2));
        causticEl.setAttribute("ry", (ry * 0.22).toFixed(2));
      }
    } else {
      // Single seamless C1-tangent metaball contour rooted flush along the vertical divider wall
      const dist = Math.max(4, (curX - lastEdgeX) * lastDir);
      const stretchRatio = Math.max(0, Math.min(1, (dist - r * 0.35) / (r * 2.25)));
      const alpha = (0.56 - stretchRatio * 0.34) * Math.PI;
      const baseHalf = r * (1.6 - stretchRatio * 0.52);

      minX = Math.min(minX, lastEdgeX - pad);
      maxX = Math.max(maxX, lastEdgeX + pad);
      minY = Math.min(minY, anchorY - baseHalf - pad);
      maxY = Math.max(maxY, anchorY + baseHalf + pad);

      const boxX = Math.floor(minX);
      const boxY = Math.floor(minY);
      const boxW = Math.max(32, Math.ceil(maxX - boxX));
      const boxH = Math.max(32, Math.ceil(maxY - boxY));
      lastBoxX = boxX;
      lastBoxY = boxY;
      lastBoxW = boxW;

      const ex = lastEdgeX - boxX;
      const cx = curX - boxX;
      const cy = curY - boxY;
      const ay = anchorY - boxY;

      const cosA = Math.cos(alpha);
      const sinA = Math.sin(alpha);
      let ptX = cx - lastDir * r * cosA;
      if ((ptX - ex) * lastDir < 1.5) ptX = ex + lastDir * 1.5;
      const ptY = cy - r * sinA;
      const pbX = ptX;
      const pbY = cy + r * sinA;

      const wtY = ay - baseHalf;
      const wbY = ay + baseHalf;
      const dxSpan = Math.max(3, (ptX - ex) * lastDir);
      const hWall = Math.max(6, baseHalf * (0.48 + stretchRatio * 0.14));
      const hOrb = Math.min(dxSpan * 0.78, r * (0.5 + stretchRatio * 0.56));

      const c1x = ex;
      const c1y = wtY + hWall;
      const c2x = ptX - lastDir * hOrb * sinA;
      const c2y = ptY + hOrb * cosA;
      const c3x = pbX - lastDir * hOrb * sinA;
      const c3y = pbY - hOrb * cosA;
      const c4x = ex;
      const c4y = wbY - hWall;

      const largeArc = alpha < Math.PI / 2 ? 1 : 0;
      const sweep = lastDir > 0 ? 1 : 0;

      openPath = [
        `M ${ex.toFixed(2)} ${wtY.toFixed(2)}`,
        `C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${
          ptX.toFixed(2)
        } ${ptY.toFixed(2)}`,
        `A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${largeArc} ${sweep} ${pbX.toFixed(2)} ${
          pbY.toFixed(2)
        }`,
        `C ${c3x.toFixed(2)} ${c3y.toFixed(2)}, ${c4x.toFixed(2)} ${c4y.toFixed(2)}, ${
          ex.toFixed(2)
        } ${wbY.toFixed(2)}`,
      ].join(" ");
      closedPath = `${openPath} Z`;

      stageEl.style.width = `${boxW}px`;
      stageEl.style.height = `${boxH}px`;
      stageEl.style.transform = `translate3d(${boxX}px,${boxY}px,0)`;
      if (svgEl) svgEl.setAttribute("viewBox", `0 0 ${boxW} ${boxH}`);
      if (specEl) {
        specEl.setAttribute("cx", (cx - lastDir * r * 0.08).toFixed(2));
        specEl.setAttribute("cy", (cy - r * 0.42).toFixed(2));
        specEl.setAttribute("rx", (r * 0.46).toFixed(2));
        specEl.setAttribute("ry", (r * 0.22).toFixed(2));
      }
      if (causticEl) {
        causticEl.setAttribute("cx", (cx + lastDir * r * 0.12).toFixed(2));
        causticEl.setAttribute("cy", (cy + r * 0.44).toFixed(2));
        causticEl.setAttribute("rx", (r * 0.42).toFixed(2));
        causticEl.setAttribute("ry", (r * 0.2).toFixed(2));
      }
    }

    const clipVal = `path("${closedPath}")`;
    glassEl.style.clipPath = clipVal;
    (glassEl.style as CSSStyleDeclaration & { webkitClipPath?: string }).webkitClipPath = clipVal;
    if (clipPathEl) clipPathEl.setAttribute("d", closedPath);
    if (bevelPathEl) bevelPathEl.setAttribute("d", openPath);
    if (rimPathEl) rimPathEl.setAttribute("d", openPath);
  };

  const stepJelly = () => {
    jellyRaf = 0;
    if (!stageEl || jellyMode === "idle") return;
    const detached = jellyMode === "detached";
    const kPos = detached ? 0.24 : 0.34;
    const dPos = detached ? 0.67 : 0.62;
    const kSize = 0.24;
    const dSize = 0.58;
    vx = (vx + (targetX - curX) * kPos) * dPos;
    vy = (vy + (targetY - curY) * kPos) * dPos;
    vrx = (vrx + (targetRx - curRx) * kSize) * dSize;
    vry = (vry + (targetRy - curRy) * kSize) * dSize;
    curX += vx;
    curY += vy;
    curRx += vrx;
    curRy += vry;
    anchorY += (curY - anchorY) * 0.22;
    paintJelly();
    const moving = Math.abs(vx) > 0.08 || Math.abs(vy) > 0.08
      || Math.abs(vrx) > 0.06 || Math.abs(vry) > 0.06
      || Math.abs(targetX - curX) > 0.25 || Math.abs(targetY - curY) > 0.25
      || Math.abs(targetRx - curRx) > 0.15 || Math.abs(targetRy - curRy) > 0.15
      || Math.abs(curY - anchorY) > 0.3;
    if (moving && typeof requestAnimationFrame === "function") {
      jellyRaf = requestAnimationFrame(stepJelly);
    } else {
      curX = targetX;
      curY = targetY;
      curRx = targetRx;
      curRy = targetRy;
      anchorY = curY;
      vx = 0;
      vy = 0;
      vrx = 0;
      vry = 0;
      paintJelly();
    }
  };

  const ensureJellyTick = () => {
    if (reducedMotion() || typeof requestAnimationFrame !== "function") {
      curX = targetX;
      curY = targetY;
      curRx = targetRx;
      curRy = targetRy;
      anchorY = curY;
      paintJelly();
      return;
    }
    if (!jellyRaf) jellyRaf = requestAnimationFrame(stepJelly);
  };

  const jelly: DividerJellyController = {
    pull(spec) {
      if (typeof document === "undefined" || !document.body) return;
      const wasMode = jellyMode;
      const clampedY = Math.max(28, Math.min((window.innerHeight || 800) - 28, spec.clientY));
      lastEdgeX = spec.edgeX;
      lastDir = spec.dir;

      if (!stageEl) {
        buildJellyElements(spec.tone);
        curRx = 9;
        curRy = 11;
        curX = spec.edgeX + spec.dir * 5;
        curY = clampedY;
        anchorY = clampedY;
        vx = 0;
        vy = 0;
        vrx = 0;
        vry = 0;
      }

      if (stageEl) stageEl.dataset.tone = spec.tone;
      if (glassEl) {
        glassEl.dataset.tone = spec.tone;
        glassEl.dataset.state = spec.detached ? "detached" : "tethered";
      }

      if (spec.detached) {
        jellyMode = "detached";
        targetRx = 16.5;
        targetRy = 16.5;
        targetX = spec.clientX + spec.dir * 4;
        targetY = clampedY;
        if (wasMode !== "detached" && !reducedMotion()) {
          vx += spec.dir * 9.5;
          vrx += 6.2;
          vry -= 5.6;
        }
      } else {
        jellyMode = "tethered";
        const p = Math.max(0, Math.min(1, spec.progress));
        const r = 10 + p * 6.5;
        targetRx = r;
        targetRy = r;
        targetX = spec.edgeX + spec.dir * (6 + p * 34);
        targetY = clampedY;
        if (wasMode === "detached" && !reducedMotion()) {
          vx -= spec.dir * 7.5;
          vrx -= 4.5;
          vry += 4.8;
        }
      }
      ensureJellyTick();
    },
    hide(committed = false) {
      if (jellyRaf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(jellyRaf);
        jellyRaf = 0;
      }
      const stage = stageEl;
      stageEl = null;
      glassEl = null;
      svgEl = null;
      clipPathEl = null;
      bevelPathEl = null;
      rimPathEl = null;
      specEl = null;
      causticEl = null;
      const wasDetached = jellyMode === "detached";
      jellyMode = "idle";
      if (!stage) return;
      if (typeof stage.animate === "function" && !reducedMotion()) {
        const bx = lastBoxX;
        const by = lastBoxY;
        const dxToWall = lastEdgeX - (bx + lastBoxW / 2);
        const anim = committed && wasDetached
          ? stage.animate([
            { transform: `translate3d(${bx}px,${by}px,0) scale(1)`, opacity: 1 },
            {
              transform: `translate3d(${bx + lastDir * 12}px,${by}px,0) scale(1.16)`,
              opacity: 0.65,
              offset: 0.36,
            },
            { transform: `translate3d(${bx + lastDir * 22}px,${by}px,0) scale(0.32)`, opacity: 0 },
          ], { duration: 190, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" })
          : stage.animate([
            { transform: `translate3d(${bx}px,${by}px,0) scale(1)`, opacity: 0.96 },
            {
              transform: `translate3d(${
                bx + dxToWall * 0.45
              }px,${by}px,0) scaleX(0.24) scaleY(1.14)`,
              opacity: 0,
            },
          ], { duration: 170, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)", fill: "forwards" });
        anim.onfinish = () => stage.remove();
        anim.oncancel = () => stage.remove();
      } else {
        stage.remove();
      }
    },
  };

  function highlight(event: PointerEvent) {
    handle.style.setProperty("--divider-y", Math.round(event.offsetY) + "px");
  }

  const endDrag = (pointerId: number, shouldCommit: boolean) => {
    if (drag?.id !== pointerId) return;
    drag = null;
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    handle.classList.remove("is-dragging");
    handle.removeAttribute?.("data-snap");
    container.classList.remove(resizingClass);
    if (shouldCommit) commit?.();
    if (stageEl) jelly.hide(false);
  };

  handle.addEventListener("pointerenter", highlight);
  handle.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const bounds = handle.getBoundingClientRect();
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, offset: event.clientX - (bounds.left + bounds.width / 2) };
    handle.classList.add("is-dragging");
    container.classList.add(resizingClass);
    highlight(event);
  });
  handle.addEventListener("pointermove", event => {
    if (drag && drag.id !== event.pointerId) return;
    highlight(event);
    if (drag && move(event.clientX - drag.offset, event.clientY, jelly) === false) {
      endDrag(event.pointerId, false);
    }
  });
  const finish = (event: PointerEvent) => endDrag(event.pointerId, true);
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
  handle.addEventListener("lostpointercapture", finish);
}
