/** Motion stays scoped to the visible cards and honors reduced motion. */
export function createMotion({ modal, choose, reduce, brands, deck, stream, inView, getVendor }: {
  modal: HTMLDialogElement;
  choose: HTMLButtonElement;
  reduce: MediaQueryList;
  brands: HTMLElement;
  deck: HTMLElement;
  stream: HTMLElement;
  inView: () => { tile: HTMLElement; r: DOMRect }[];
  getVendor: () => number;
}) {
  // Use a short portion of the vector to the source. Keep the resting tilt throughout.
  const center = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2];

  const ease = "cubic-bezier(.18,.8,.18,1)";
  function move(el: Element, frames: Keyframe[], duration = 290, delay = 0, easing = ease) {
    if (reduce.matches) return;
    el.animate(frames, { duration, delay, fill: "backwards", easing });
  }
  function settle(el: Element, from: DOMRect, reason: string, delay = 0) {
    const [x, y] = center(el.getBoundingClientRect()), [sx, sy] = center(from);
    const dx = sx - x, dy = sy - y, d = Math.hypot(dx, dy);
    const search = reason === "search", brand = reason === "brand";
    if (search && d < 1) return;
    const limit = search ? 66 : brand ? 62 : reason === "open" ? 92 : 44;
    const ratio = Math.min(1, limit / Math.max(1, d));
    move(
      el,
      [
        {
          translate: dx * ratio + "px " + dy * ratio + "px",
          opacity: search && ratio === 1 ? 1 : 0,
          scale: search ? 1 : brand ? .95 : .92,
        },
        { opacity: 1, offset: .68 },
        { translate: "0px 0px", opacity: 1, scale: 1 },
      ],
      search ? 210 : brand ? 350 : reason === "open" ? 390 : 315,
      delay,
      "cubic-bezier(.21,.69,.21,1)",
    );
  }
  let release: (() => void) | undefined;
  function returnToComposer(tile: HTMLElement) {
    const clone = tile.cloneNode(true) as HTMLElement;
    clone.classList.add("flight");
    clone.tabIndex = -1;
    clone.setAttribute("aria-hidden", "true");
    const [x, y] = center(tile.getBoundingClientRect()),
      [tx, ty] = center(choose.getBoundingClientRect());
    const w = tile.offsetWidth, h = tile.offsetHeight;
    Object.assign(clone.style, {
      left: (x - w / 2) + "px",
      top: (y - h / 2) + "px",
      width: w + "px",
      height: h + "px",
    });
    const matrix = new DOMMatrix(
      getComputedStyle(tile).transform === "none" ? undefined : getComputedStyle(tile).transform,
    );
    matrix.e = 0;
    matrix.f = 0;
    tile.style.visibility = "hidden";
    modal.append(clone);
    const anim = clone.animate([
      { transform: matrix.toString(), opacity: 1 },
      { opacity: .92, offset: .44 },
      { transform: "translate(" + (tx - x) + "px," + (ty - y) + "px) scale(.34)", opacity: 0 },
    ], { duration: 315, fill: "both", easing: "cubic-bezier(.36,.03,.23,1)" });
    release = () => {
      anim.cancel();
      tile.style.visibility = "";
      clone.remove();
    };
  }
  function stopFlights() {
    release?.();
    release = undefined;
    modal.querySelector(".departing")?.remove();
  }
  // Keep the controls stationary. Move just the content a short distance along the mode axis.
  function enterMode(el: Element, direction: number, delay = 0) {
    move(
      el,
      [
        { opacity: 0, translate: "0 " + direction * 14 + "px" },
        { opacity: 1, translate: "0 0" },
      ],
      220,
      delay,
      "cubic-bezier(.18,.72,.22,1)",
    );
  }
  function fadePrevious(direction = 0) {
    const rect = stream.getBoundingClientRect();
    const layer = document.createElement("div");
    layer.style.top = stream.offsetTop + "px";
    layer.className = "departing";
    layer.inert = true;
    layer.setAttribute("aria-hidden", "true");
    for (const { tile, r } of inView()) {
      if (!tile.classList.contains("tile")) continue;
      const outgoing = tile.cloneNode(true) as HTMLElement, [x, y] = center(r);
      outgoing.removeAttribute("data-id");
      const style = getComputedStyle(tile);
      Object.assign(outgoing.style, {
        left: (x - rect.left - tile.offsetWidth / 2) + "px",
        top: (y - rect.top - tile.offsetHeight / 2) + "px",
        width: tile.offsetWidth + "px",
        height: tile.offsetHeight + "px",
        opacity: style.opacity,
        transform: "rotate(" + style.getPropertyValue("--tilt") + ")",
      });
      layer.append(outgoing);
    }
    deck.append(layer);
    const a = layer.animate([
      { opacity: 1 },
      {
        opacity: 0,
        transform: direction
          ? "translateY(" + (-direction * 12) + "px)"
          : "translateX(10px) scale(.97)",
      },
    ], { duration: direction ? 115 : 145, fill: "forwards", easing: "ease-out" });
    a.onfinish = () => layer.remove();
  }
  // Move only on-screen cards. Keep their native scroll container and the lens still.
  const pulses = new Set<Animation>();
  let lastPulse = -Infinity;
  function stopPulse() {
    for (const a of pulses) a.cancel();
    pulses.clear();
    lastPulse = -Infinity;
  }
  // A damped impulse with a slow start and one soft rebound, timed by distance.
  const impulse = Array.from({ length: 41 }, (_, i) => {
    const t = (i / 40) ** 1.27;
    return Math.sin(11 * t) * Math.exp(-4.6 * t) * (1 - Math.exp(-17 * t)) * (1 - t * t) * 2;
  });
  function trackPulse(animation: Animation) {
    pulses.add(animation);
    animation.onfinish = animation.oncancel = () => pulses.delete(animation);
  }
  // Let the card settle even on a fast exit. Crossing its moving edge must not stack impulses.
  function rockTile(tile: HTMLElement, x: number, seed: number) {
    if (reduce.matches || tile.getAnimations().some(a => pulses.has(a))) return;
    // Use the same identity as the artwork so filtering and reordering never change the gesture.
    const direction = x < tile.offsetWidth / 2 ? -1 : 1;
    const variant = (seed >>> 21) % 4;
    const strength = .9 + (seed % 21) / 100;
    const duration = [460, 480, 510, 420][variant] + ((seed >>> 8) % 61) - 30;
    const frames = impulse.map((k, i) => {
      const arc = Math.sin(Math.PI * i / (impulse.length - 1)) ** 2;
      const turn = direction * strength;
      switch (variant) {
        case 0: // Drift sideways, then settle in a shallow arc.
          return {
            translate: (2.5 * turn * k) + "px " + (-1.2 * arc) + "px",
            rotate: (-.6 * turn * k) + "deg",
          };
        case 1: // Rock in place.
          return { rotate: (1.55 * turn * k) + "deg" };
        case 2: // Lift one corner before the whole card floats up.
          return {
            rotate: (1.3 * turn * k) + "deg",
            translate: "0 " + (-2.6 * strength * arc) + "px",
          };
        default: // A short vertical bounce.
          return { translate: "0 " + (-2.2 * strength * k) + "px" };
      }
    });
    trackPulse(tile.animate(frames, { id: "tile-rock", composite: "add", duration }));
  }
  function pulseCards() {
    const now = performance.now();
    if (reduce.matches || now - lastPulse < 165) return;
    lastPulse = now;
    const anchor = brands.children[getVendor()], [x, y] = center(anchor.getBoundingClientRect());
    const visible = inView().map(({ tile }) => tile).filter(el => el.classList.contains("tile"));
    for (const card of [...brands.children, ...visible]) {
      const [cx, cy] = center(card.getBoundingClientRect());
      const active = card === anchor, model = card.classList.contains("tile");
      const amplitude = active ? -1 : model ? 7 : -5.5;
      const lift = active ? 0 : (cy - y) / 128;
      const rotation = active ? .14 : model ? 1.18 : .85;
      const sign = cy < y ? -1 : 1;
      const a = card.animate(
        impulse.map(k => ({
          translate: (k * amplitude) + "px " + (k * lift) + "px",
          rotate: (k * sign * rotation) + "deg",
        })),
        {
          id: "nudge",
          composite: "add",
          delay: Math.min(90, Math.hypot(cx - x, cy - y) * .155),
          duration: active ? 380 : 475,
        },
      );
      trackPulse(a);
    }
  }
  reduce.addEventListener("change", stopPulse);
  return {
    move,
    settle,
    enterMode,
    returnToComposer,
    stopFlights,
    fadePrevious,
    stopPulse,
    pulseCards,
    rockTile,
  };
}
