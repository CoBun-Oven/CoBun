type ReadPreference = (key: string, fallback: string) => string;

/** Bind the six specimen controls and the Chat entrance animation. */
function bindSpecimenScene(readLocalStorage: ReadPreference): void {
  const scene = document.querySelector<SVGSVGElement>("#specimen-scene");
  if (!scene) return;
  const svg = scene;
  const locale = document.documentElement.lang;
  const language = locale === "zh-TW" ? "zh-TW" : locale.startsWith("zh") ? "zh-CN" : "en";

  const outline = "M0 -44 38 -25 38 18 0 37 -38 18 -38 -25Z";
  const seam = "M-38 -25 0 -6 38 -25";
  const guides = "M-29 -20 0 -34.5 29 -20 M0 -34.5V-6 M-29 -17V6 M29 -17V6";
  const floor = "M-29 14 0 28.5 29 14 M-18 8.5 -29 14 M18 8.5 29 14 M-14.5 21.25 0 14";

  const specimens = [
    {
      name: { en: "Balance scale", "zh-CN": "天平", "zh-TW": "天平" },
      x: -8,
      y: -67,
      color: "#996b3d",
      art:
        '<path d="m-10 15 8-4 12 4-8 4Z M-1 13V-15h2v28Z"/><path fill="none" d="M-20-12 0-16 20-12 M-17-12.6-24 4 M-17-12.6-10 4 M17-12.6 10 4 M17-12.6 24 4"/><path d="M-24 4q7 10 14 0Z M10 4q7 10 14 0Z"/><circle class="dial" cy="-16" r="2.3"/>',
    },
    {
      name: { en: "Fujifilm camera", "zh-CN": "富士相机", "zh-TW": "富士相機" },
      x: 56,
      y: -52,
      color: "#457966",
      art:
        '<path d="M-24-9l8-6 37 0 7 5-8 6H-24Z" fill="#dce5e3"/><path d="M20-4l8-6v21l-8 6Z" fill="#56625f"/><rect x="-24" y="-9" width="44" height="26" rx="2.2" fill="#374440"/><path d="M-24-7a2 2 0 0 1 2-2h40a2 2 0 0 1 2 2v5h-44Z" fill="#e7eeeb"/><rect x="-21" y="-7.6" width="8.2" height="4.8" rx=".9" fill="#5a726c"/><path d="M-19-6h3.7" stroke="#c7e0d6" stroke-width=".75"/><path d="M12-11v-2h6v2M-13-11v-1h5v1" fill="none"/><path d="M-20 2h5m-5 3h4m-4 3h4m-4 3h5" stroke="#748780" stroke-width=".65"/><circle cx="4.5" cy="7.9" r="12" fill="#b4c3be"/><circle cx="4.5" cy="7.9" r="9" fill="#354640"/><circle class="dial" cx="4.5" cy="7.9" r="6.5"/><circle cx="4.5" cy="7.9" r="4.8" fill="#254e46"/><path d="M1.5 7.1q.7-2.6 3.1-2.5" fill="none" stroke="#b1ddd0" stroke-width=".85"/><text x="18" y="23" text-anchor="end" fill="#45645a" stroke="none" font-family="sans-serif" font-size="4.5" font-weight="700" letter-spacing=".24">FUJIFILM</text>',
    },
    {
      name: { en: "Oscilloscope", "zh-CN": "示波器", "zh-TW": "示波器" },
      x: -70,
      y: -34,
      color: "#a55376",
      art:
        '<path d="M-19-13.5-7-19.5 20-6 8 0Z M8 0 20-6 20 16 8 22Z"/><path class="detail" d="m11 3 6-3 M11 5l6-3 M11 7l6-3"/><g transform="matrix(1 .5 0 1 -19 -13.5)"><rect width="27" height="22" rx="1"/><rect x="3" y="3" width="18" height="13" rx="1"/><path class="dial" d="M5 10h4l2-4 3 7 2-4h3"/><circle cx="24" cy="7" r="1"/><circle cx="24" cy="12" r="1"/><path d="M4 19h8"/></g>',
    },
    {
      name: { en: "Bread bun", "zh-CN": "小面包", "zh-TW": "小麵包" },
      x: -76,
      y: 30,
      color: "#b87638",
      art:
        '<path d="M-21 12 L0 22 L21 12 L0 2 Z" fill="none" class="detail"/><path d="M-17 11 C-17 -6 17 -6 17 11 C17 15 9 18 0 18 C-9 18 -17 15 -17 11 Z"/><path class="detail" d="M-15 11.5 C-9 15 9 15 15 11.5"/><path class="dial" d="M-7 1 C-4 2.5 -1 5 1 8 M1 -1 C4 0.5 7 3 9 6"/><path class="detail" d="M-5 -8 Q-3 -12 -5 -15 M1 -10 Q3 -14 1 -17 M7 -8 Q9 -12 7 -15"/>',
    },
    {
      name: { en: "Microscope", "zh-CN": "显微镜", "zh-TW": "顯微鏡" },
      x: 53,
      y: 55,
      color: "#487691",
      art:
        '<path d="m-16 15 13-6 18 6-13 7Z M-16 15l18 7 13-7v3L2 25l-18-7Z"/><path d="M2 14C15 7 17-3 10-12l-4 2C11-1 7 6-2 10v4Z M8-11l-8-5-2 3 10 6Z"/><path d="m-11 1 12-6 10 4-12 6Z M-7-9l10-16 5 3-10 16Z"/><path d="m1-25 2-4 7 4-2 4Z M-6-9l4 2-2 4-4-2Z"/><circle cx="9" cy="-4" r="3.4"/><path class="dial" d="M7-4a2 2 0 0 1 4 0"/>',
    },
    {
      name: { en: "Compass", "zh-CN": "罗盘", "zh-TW": "羅盤" },
      x: -15,
      y: 70,
      color: "#8b6452",
      art:
        '<path d="M-20 2v4a20 10 0 0 0 40 0V2Z"/><ellipse cy="2" rx="20" ry="10"/><ellipse class="detail" cy="2" rx="16.5" ry="7.5"/><path class="detail" d="M-14 2h2 M12 2h2 M0-5v2 M0 7v2"/><path d="M-11 7 0-1 11-3 0 5Z"/><path class="dial" d="M0 1 11-3 1 4"/><circle cy="2" r="1.3"/>',
    },
  ];

  const clockwiseStep = [4, 5, 3, 2, 0, 1];
  const enterDelays = [0, 640, 730, 820, 910, 1015];
  const enterVectors = [[0, 0], [18, -4], [15, 10], [-2, 18], [-16, 8], [-18, -4]];
  const CUBE_VERTS = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
    [0, 1, 1],
  ];
  const CUBE_FACES = [
    { verts: [4, 5, 6, 7], n: [0, 0, 1] },
    { verts: [0, 3, 2, 1], n: [0, 0, -1] },
    { verts: [0, 1, 5, 4], n: [0, -1, 0] },
    { verts: [3, 7, 6, 2], n: [0, 1, 0] },
    { verts: [0, 4, 7, 3], n: [-1, 0, 0] },
    { verts: [1, 2, 6, 5], n: [1, 0, 0] },
  ];

  let active: SVGGElement | null = null;
  let closeTimer: number | undefined;
  let enterEndTimer: number | undefined;
  let tumbleRaf = 0;
  let leadCell: SVGGElement | null = null;
  let tumbleGroup: SVGGElement | null = null;
  let touchedOpenCell: SVGGElement | null = null;

  function isDarkTheme() {
    const dt = document.documentElement.getAttribute("data-theme");
    if (dt === "dark") return true;
    if (dt === "light") return false;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function mixRgb(a: number[], b: number[], t: number) {
    const k = Math.max(0, Math.min(1, t));
    return "rgb(" + Math.round(a[0] + (b[0] - a[0]) * k) + ","
      + Math.round(a[1] + (b[1] - a[1]) * k) + ","
      + Math.round(a[2] + (b[2] - a[2]) * k) + ")";
  }

  function renderTumbleFrame(theta: number, zOffset: number, opacity: number) {
    if (!tumbleGroup) return;
    const dark = isDarkTheme();
    const topCol = dark ? [49, 45, 40] : [255, 255, 255];
    const leftCol = dark ? [37, 34, 30] : [248, 246, 242];
    const rightCol = dark ? [27, 24, 21] : [237, 232, 224];
    const HALF_PI = Math.PI / 2;
    const pastFlat = theta > HALF_PI;
    const alpha = pastFlat ? theta - HALF_PI : 0;
    const c = Math.cos(pastFlat ? alpha : theta);
    const s = Math.sin(pastFlat ? alpha : theta);

    const pts = CUBE_VERTS.map(([du, dv, dw]) => {
      let u, w;
      if (!pastFlat) {
        u = 1 + du * c - dw * s;
        w = du * s + dw * c + zOffset;
      } else {
        const uRest = 1 - dw;
        const wRest = du;
        u = uRest * c - wRest * s;
        w = uRest * s + wRest * c + zOffset;
      }
      return [38 * (u - dv), 37 - 19 * (u + dv) - 43 * w];
    });

    const edgeCounts = new Map<string, number>();
    let polysHtml = "";
    for (const face of CUBE_FACES) {
      const [nu0, nv0, nw0] = face.n;
      const nu = nu0 * Math.cos(theta) - nw0 * Math.sin(theta);
      const nv = nv0;
      const nw = nu0 * Math.sin(theta) + nw0 * Math.cos(theta);
      if (-nu - nv + nw <= 0.001) continue;
      const fill = nv < -0.5
        ? "rgb(" + rightCol[0] + "," + rightCol[1] + "," + rightCol[2] + ")"
        : mixRgb(leftCol, topCol, Math.max(0, Math.min(1, nw)));
      const pStr = face.verts.map(i => pts[i][0].toFixed(2) + "," + pts[i][1].toFixed(2)).join(" ");
      polysHtml += '<polygon points="' + pStr + '" fill="' + fill + '"/>';
      for (let i = 0; i < 4; i++) {
        const a = face.verts[i], b = face.verts[(i + 1) % 4];
        const key = a < b ? a + "-" + b : b + "-" + a;
        edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
      }
    }

    let seamsHtml = "", rimsHtml = "";
    for (const [key, count] of edgeCounts.entries()) {
      const [a, b] = key.split("-").map(Number);
      const line = '<line class="' + (count === 2 ? "seam" : "rim")
        + '" x1="' + pts[a][0].toFixed(2) + '" y1="' + pts[a][1].toFixed(2)
        + '" x2="' + pts[b][0].toFixed(2) + '" y2="' + pts[b][1].toFixed(2) + '"/>';
      if (count === 2) seamsHtml += line;
      else rimsHtml += line;
    }
    tumbleGroup.setAttribute("opacity", opacity.toFixed(3));
    tumbleGroup.innerHTML = polysHtml + seamsHtml + rimsHtml;
  }

  function stopTumble() {
    if (tumbleRaf) {
      cancelAnimationFrame(tumbleRaf);
      tumbleRaf = 0;
    }
    if (leadCell) leadCell.classList.remove("tumbling");
    if (tumbleGroup) tumbleGroup.innerHTML = "";
  }

  function startLeadTumble() {
    stopTumble();
    const group = tumbleGroup;
    if (!leadCell || !group) return;
    leadCell.classList.add("tumbling");
    const start = performance.now() + 40;
    const HALF_PI = Math.PI / 2;
    const tick = (now: number) => {
      const elapsed = now - start;
      if (elapsed < 0) {
        group.setAttribute("opacity", "0");
        tumbleRaf = requestAnimationFrame(tick);
        return;
      }
      let theta: number;
      let zOffset = 0, opacity = 1;
      if (elapsed < 180) {
        const p = elapsed / 180;
        zOffset = 0.78 * (1 - p * p);
        theta = 0.05 * p;
        opacity = Math.min(1, elapsed / 70);
      } else if (elapsed < 330) {
        const p = (elapsed - 180) / 150;
        theta = 0.05 + 0.30 * (1 - (1 - p) * (1 - p));
        zOffset = Math.sin(p * Math.PI) * 0.04;
      } else if (elapsed < 520) {
        const p = (elapsed - 330) / 190;
        theta = 0.35 + (HALF_PI - 0.35) * Math.pow(p, 1.9);
      } else if (elapsed < 670) {
        theta = HALF_PI + Math.sin(((elapsed - 520) / 150) * Math.PI) * 0.21;
      } else if (elapsed < 785) {
        theta = HALF_PI - Math.sin(((elapsed - 670) / 115) * Math.PI) * 0.096;
      } else if (elapsed < 865) {
        theta = HALF_PI + Math.sin(((elapsed - 785) / 80) * Math.PI) * 0.038;
      } else if (elapsed < 915) {
        theta = HALF_PI - Math.sin(((elapsed - 865) / 50) * Math.PI) * 0.012;
      } else {
        stopTumble();
        return;
      }
      renderTumbleFrame(theta, zOffset, opacity);
      tumbleRaf = requestAnimationFrame(tick);
    };
    tumbleRaf = requestAnimationFrame(tick);
  }

  const headingEl = document.getElementById("emptyStateHeading");
  const isChatMode = () => document.body.dataset.mode === "chat";
  const defaultHeadingText = headingEl?.dataset.chatTitle || headingEl?.textContent || "";
  const whispers: Record<string, { en: string; "zh-CN": string; "zh-TW": string }> = {
    "Balance scale": {
      en: "Weigh the trade-offs, find the balance",
      "zh-CN": "权衡取舍，找到平衡点",
      "zh-TW": "權衡取捨，找到平衡點",
    },
    "Fujifilm camera": {
      en: "Frame this moment, keep the spark",
      "zh-CN": "定格此刻，留住灵感",
      "zh-TW": "定格此刻，留住靈感",
    },
    Oscilloscope: {
      en: "Trace the signal, clear the noise",
      "zh-CN": "理顺脉络，听见信号",
      "zh-TW": "理順脈絡，聽見訊號",
    },
    "Bread bun": {
      en: "Fresh out of the oven, talk while it’s warm",
      "zh-CN": "刚出炉的念头，趁热聊",
      "zh-TW": "剛出爐的念頭，趁熱聊",
    },
    Microscope: {
      en: "Zoom into the details, see it clearly",
      "zh-CN": "把细节放大，慢慢看清",
      "zh-TW": "把細節放大，慢慢看清",
    },
    Compass: {
      en: "Set the direction before the next step",
      "zh-CN": "先定方向，再迈下一步",
      "zh-TW": "先定方向，再邁下一步",
    },
  };
  let activeHeadingText = defaultHeadingText;
  let headingSwapTimer: number | undefined;
  let headingLeaveTimer: number | undefined;
  const composerEl = document.getElementById("composer");

  function motionDisabled(): boolean {
    if (readLocalStorage("cobun.webui.specimenMotion", "on") === "off") return true;
    return Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
  }

  function renderHeadingChars(text: string, baseDelayMs = 0, fromSpecimen = false) {
    if (!headingEl || !isChatMode()) return;
    activeHeadingText = text;
    headingEl.classList.remove("leaving");
    headingEl.classList.toggle("from-specimen", fromSpecimen);
    headingEl.style.setProperty("--base-delay", baseDelayMs + "ms");
    headingEl.setAttribute("aria-label", text);
    headingEl.textContent = "";
    if (language === "en") {
      let charIndex = 0;
      for (const unit of text.split(/(\s+)/)) {
        if (!unit) continue;
        if (/^\s+$/.test(unit)) {
          headingEl.append(document.createTextNode(unit));
          continue;
        }
        const word = document.createElement("span");
        word.className = "ch-word";
        for (const ch of Array.from(unit)) {
          const span = document.createElement("span");
          span.className = "ch";
          span.style.setProperty("--i", String(charIndex++));
          span.textContent = ch;
          word.append(span);
        }
        headingEl.append(word);
      }
      return;
    }
    Array.from(text).forEach((unit, idx) => {
      const span = document.createElement("span");
      span.className = /[，。、；：？！]/u.test(unit) ? "ch ch-punct" : "ch";
      span.style.setProperty("--i", String(idx));
      span.textContent = unit;
      headingEl.append(span);
    });
  }

  function morphHeading(nextText: string, fromSpecimen = false) {
    if (!headingEl || !isChatMode() || nextText === activeHeadingText) return;
    clearTimeout(headingSwapTimer);
    if (motionDisabled()) {
      headingEl.textContent = nextText;
      activeHeadingText = nextText;
      return;
    }
    headingEl.classList.add("leaving");
    headingSwapTimer = window.setTimeout(() => {
      renderHeadingChars(nextText, 0, fromSpecimen);
    }, 240);
  }

  function triggerComposerPopIn() {
    if (!composerEl || motionDisabled()) return;
    composerEl.classList.remove("pop-in");
    void composerEl.offsetWidth;
    composerEl.classList.add("pop-in");
  }

  composerEl?.addEventListener("animationend", (event) => {
    if (event.animationName === "composer-pop-in") composerEl.classList.remove("pop-in");
  });

  function reveal(cell: SVGGElement | null) {
    clearTimeout(closeTimer);
    if (cell) {
      if (!isChatMode()) return;
      stopTumble();
      clearTimeout(enterEndTimer);
      svg.classList.remove("entering");
      const key = cell.dataset.specimenKey || "";
      const whisper = whispers[key]?.[language];
      if (whisper) {
        clearTimeout(headingLeaveTimer);
        headingLeaveTimer = window.setTimeout(() => morphHeading(whisper, true), 80);
      }
    } else if (isChatMode() && defaultHeadingText && activeHeadingText !== defaultHeadingText) {
      clearTimeout(headingLeaveTimer);
      headingLeaveTimer = window.setTimeout(() => morphHeading(defaultHeadingText, false), 420);
    }
    if (active === cell) return;
    if (active) {
      active.classList.remove("active");
      active.setAttribute("aria-pressed", "false");
    }
    active = cell;
    svg.classList.toggle("exploring", Boolean(cell));
    if (cell) {
      cell.classList.add("active");
      cell.setAttribute("aria-pressed", "true");
    }
  }

  function playEntrance() {
    if (!isChatMode() || motionDisabled()) return;
    clearTimeout(enterEndTimer);
    clearTimeout(headingSwapTimer);
    clearTimeout(headingLeaveTimer);
    reveal(null);
    svg.classList.remove("entering");
    void svg.getBoundingClientRect();
    svg.classList.add("entering");
    startLeadTumble();
    if (defaultHeadingText) renderHeadingChars(defaultHeadingText, 120, false);
    triggerComposerPopIn();
    enterEndTimer = window.setTimeout(() => {
      stopTumble();
      svg.classList.remove("entering");
    }, 1510);
  }

  specimens.forEach((s, idx) => {
    const cell = document.createElementNS("http://www.w3.org/2000/svg", "g");
    cell.setAttribute("transform", "translate(" + s.x + " " + s.y + ")");
    cell.setAttribute("class", "cell");
    cell.setAttribute("tabindex", "0");
    cell.setAttribute("role", "button");
    cell.setAttribute("aria-label", s.name[language]);
    cell.setAttribute("aria-pressed", "false");
    cell.dataset.specimenKey = s.name.en;
    cell.style.setProperty("--specimen-accent", s.color);
    const step = clockwiseStep[idx];
    const [ex, ey] = enterVectors[step];
    cell.style.setProperty("--enter-delay", enterDelays[step] + "ms");
    cell.style.setProperty("--enter-x", ex + "px");
    cell.style.setProperty("--enter-y", ey + "px");
    if (step === 0) {
      cell.classList.add("enter-lead");
      leadCell = cell;
    } else if (step === 5) { cell.classList.add("enter-finale"); }

    cell.innerHTML = '<path class="hit" d="' + outline + '"/>'
      + '<g class="float">'
      + '<path class="case" d="' + outline + '"/>'
      + '<path class="lid" d="M0-44 38-25 0-6 -38-25Z"/>'
      + '<path class="side" d="M0-6 38-25 38 18 0 37Z"/>'
      + '<path class="seam" d="' + seam + '"/>'
      + '<g class="interior"><path class="construction" d="' + guides + '"/><path class="floor" d="'
      + floor + '"/><g class="machine">' + s.art + "</g></g>"
      + '<path class="rim" d="' + outline + '"/>'
      + '<path class="focus-mark" d="M-6-37.5 0-40.5 6-37.5"/>'
      + "</g>"
      + (step === 0 ? '<g class="tumble-3d"></g>' : "");
    if (step === 0) tumbleGroup = cell.querySelector<SVGGElement>(".tumble-3d");
    svg.append(cell);

    cell.addEventListener("pointerenter", e => {
      if (e.pointerType !== "touch") reveal(cell);
    });
    cell.addEventListener("pointerleave", ev => {
      if (ev.pointerType === "touch" || active !== cell) return;
      const next = ev.relatedTarget instanceof Element
        ? ev.relatedTarget.closest<SVGGElement>(".cell")
        : null;
      if (next) {
        reveal(next);
        return;
      }
      closeTimer = window.setTimeout(
        () => reveal(svg.querySelector<SVGGElement>(".cell:focus-visible")),
        85,
      );
    });
    cell.addEventListener("focus", () => {
      if (cell.matches(":focus-visible")) reveal(cell);
    });
    cell.addEventListener("blur", ev => {
      if (active === cell)
        reveal(
          ev.relatedTarget instanceof Element
            ? ev.relatedTarget.closest<SVGGElement>(".cell")
            : null,
        );
    });
    cell.addEventListener("click", ev => {
      const toggle = ev.detail === 0 || touchedOpenCell === cell;
      reveal(toggle && active === cell ? null : cell);
      touchedOpenCell = null;
    });
    cell.addEventListener("keydown", ev => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      if (!ev.repeat) reveal(active === cell ? null : cell);
    });
  });

  document.addEventListener("pointerdown", ev => {
    const target = ev.target instanceof Element
      ? ev.target.closest<SVGGElement>("#specimen-scene .cell")
      : null;
    touchedOpenCell = ev.pointerType === "touch" && active === target ? target : null;
    if (!target && (active !== null || isChatMode())) reveal(null);
  });
  svg.addEventListener("keydown", ev => {
    if (ev.key === "Escape") reveal(null);
  });

  if (typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (!isChatMode()) {
        clearTimeout(closeTimer);
        clearTimeout(enterEndTimer);
        clearTimeout(headingSwapTimer);
        clearTimeout(headingLeaveTimer);
        stopTumble();
        svg.classList.remove("entering", "exploring");
        if (active) {
          active.classList.remove("active");
          active.setAttribute("aria-pressed", "false");
          active = null;
        }
        activeHeadingText = defaultHeadingText;
      }
    }).observe(document.body, { attributes: true, attributeFilter: ["data-mode"] });
  }

  document.addEventListener("cobun:specimen-motion", () => {
    if (readLocalStorage("cobun.webui.specimenMotion", "on") === "off") {
      clearTimeout(enterEndTimer);
      stopTumble();
      svg.classList.remove("entering");
    }
  });

  const emptyEl = document.getElementById("emptyState");
  if (emptyEl && typeof MutationObserver !== "undefined") {
    let wasHidden = emptyEl.hidden;
    new MutationObserver(() => {
      if (wasHidden && !emptyEl.hidden) playEntrance();
      wasHidden = emptyEl.hidden;
    }).observe(emptyEl, { attributes: true, attributeFilter: ["hidden"] });
    if (!emptyEl.hidden) playEntrance();
  }
}

/** Bind the interactive porcelain tabletop oven on the Task empty canvas. */
function bindTaskOven(): void {
  const oven = document.getElementById("taskOvenScene");
  const heading = document.getElementById("emptyStateHeading");
  if (!oven) return;
  const isTaskMode = () => document.body.dataset.mode === "task";
  const locale = document.documentElement.lang;
  const lang = locale === "zh-TW" ? "zh-TW" : locale.startsWith("zh") ? "zh-CN" : "en";
  const defaultTitle = heading?.dataset.taskTitle || heading?.textContent || "";
  const copyMap = {
    baking: {
      en: "Warming up, dough rising and browning…",
      "zh-CN": "炉温升起，面团正在膨胀上色…",
      "zh-TW": "爐溫升起，麵糰正在膨脹上色…",
    },
    ding: {
      en: [
        "Fresh out of the oven, ready to build",
        "Just the right heat, hand it to CoBun",
        "Proofed and warm, ready to start",
      ],
      "zh-CN": ["刚出炉，随时可以开工", "炉温正好，交给 CoBun 吧", "面团醒好了，准备落笔"],
      "zh-TW": ["剛出爐，隨時可以開工", "爐溫正好，交給 CoBun 吧", "麵糰醒好了，準備落筆"],
    },
    alreadyBaked: {
      en: [
        "Already baked — any longer and it’ll char",
        "Freshly golden already, no need to re-bake",
      ],
      "zh-CN": ["已经烤好啦，再烤就焦了", "这盘刚好出炉，不用再烤啦"],
      "zh-TW": ["已經烤好啦，再烤就焦了", "這盤剛好出爐，不用再烤啦"],
    },
  };
  let dingIdx = 0;
  let shakeIdx = 0;
  let bakeTimer: number | undefined;
  let resetTimer: number | undefined;
  let swapTimer: number | undefined;
  let shakeTimer: number | undefined;
  let dingTimer: number | undefined;

  const setHeading = (nextText: string) => {
    if (!heading || !isTaskMode() || heading.textContent === nextText) return;
    clearTimeout(swapTimer);
    heading.classList.add("swapping");
    swapTimer = window.setTimeout(() => {
      if (!isTaskMode()) return;
      heading.textContent = nextText;
      heading.classList.remove("swapping");
    }, 220);
  };

  const triggerBake = () => {
    if (!isTaskMode() || oven.classList.contains("is-baking")) return;
    clearTimeout(bakeTimer);
    clearTimeout(resetTimer);
    if (oven.classList.contains("is-toasted")) {
      clearTimeout(shakeTimer);
      oven.classList.remove("is-shaking");
      void oven.offsetWidth;
      oven.classList.add("is-shaking");
      const warn = copyMap.alreadyBaked[lang][shakeIdx % copyMap.alreadyBaked[lang].length];
      shakeIdx += 1;
      setHeading(warn);
      shakeTimer = window.setTimeout(() => oven.classList.remove("is-shaking"), 460);
      resetTimer = window.setTimeout(() => setHeading(defaultTitle), 2200);
      return;
    }
    clearTimeout(dingTimer);
    oven.classList.remove("is-ding");
    void oven.offsetWidth;
    oven.classList.add("is-baking");
    setHeading(copyMap.baking[lang]);
    bakeTimer = window.setTimeout(() => {
      if (!isTaskMode()) return;
      oven.classList.remove("is-baking");
      oven.classList.add("is-toasted", "is-ding");
      const phrase = copyMap.ding[lang][dingIdx % copyMap.ding[lang].length];
      dingIdx += 1;
      setHeading(phrase);
      dingTimer = window.setTimeout(() => oven.classList.remove("is-ding"), 580);
      resetTimer = window.setTimeout(() => setHeading(defaultTitle), 3200);
    }, 1550);
  };

  if (typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (!isTaskMode()) {
        clearTimeout(bakeTimer);
        clearTimeout(resetTimer);
        clearTimeout(swapTimer);
        clearTimeout(shakeTimer);
        clearTimeout(dingTimer);
        oven.classList.remove("is-baking", "is-ding", "is-shaking");
      }
    }).observe(document.body, { attributes: true, attributeFilter: ["data-mode"] });
  }

  oven.addEventListener("click", triggerBake);
  oven.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      triggerBake();
    }
  });
}

export const WEB_UI_CLIENT_SPECIMENS_SCRIPT =
  `(${bindSpecimenScene.toString()})(readLocalStorage);\n(${bindTaskOven.toString()})();\n`;
