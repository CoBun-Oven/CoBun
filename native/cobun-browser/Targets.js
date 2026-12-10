// Runs in a WebKit isolated content world. The page and model cannot supply scripts.
(() => {
  const targets = new Map();
  let observedURL;
  let observedOrder = [];
  let pickerActive = false;
  let pickerCleanup = null;
  let lastPickedEl = null;
  let overlayHost = null;
  let overlayShadow = null;
  let feedbackTimer = null;

  const SENSITIVE_AUTOCOMPLETE = /(?:password|cc-number|cc-csc|cc-exp|one-time-code)/i;
  const ALLOWED_KEYS = new Set([
    "Enter",
    "Escape",
    "Tab",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Backspace",
    "Space",
    " ",
    "Home",
    "End",
    "PageUp",
    "PageDown",
  ]);
  const CONTROL_SELECTOR = [
    "button",
    "a[href]",
    "input:not([type=hidden]):not([type=password])",
    "textarea",
    "select",
    "[contenteditable]:not([contenteditable=false])",
    "[role=button]",
    "[role=link]",
    "[role=textbox]",
    "[role=combobox]",
    "[role=checkbox]",
    "[role=radio]",
    "[role=switch]",
    "[role=tab]",
    "[role=menuitem]",
  ].join(",");

  function cleanText(raw, max) {
    return String(raw || "")
      .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  function isSensitiveField(el) {
    if (!el) return false;
    const tag = el.tagName?.toLowerCase();
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "password" || type === "hidden") return true;
    }
    const ac = el.getAttribute?.("autocomplete") || "";
    const name = el.getAttribute?.("name") || "";
    return SENSITIVE_AUTOCOMPLETE.test(ac) || /\b(?:password|passwd|cvv|cvc|credit.?card)\b/i.test(name);
  }

  function viewOf(el) {
    return el?.ownerDocument?.defaultView || window;
  }

  function parentNodeAcrossShadow(el) {
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode?.();
    if (root && root.host) return root.host;
    return null;
  }

  function visible(el, cache) {
    if (!el?.isConnected) return false;
    for (let current = el; current; current = parentNodeAcrossShadow(current)) {
      let ok = cache?.get(current);
      if (ok === false) return false;
      if (ok === undefined) {
        if (current.matches?.("[inert],[hidden],[aria-hidden=true]")) {
          ok = false;
        } else {
          const win = viewOf(current);
          const style = win.getComputedStyle(current);
          ok = !(parseFloat(style.opacity) < 0.1 || style.visibility !== "visible" || style.display === "none");
        }
        cache?.set(current, ok);
        if (!ok) return false;
      }
    }
    return true;
  }

  function isEditableInput(el) {
    const tag = el.tagName?.toLowerCase();
    if (tag === "textarea" || tag === "select") return true;
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      return !["button", "submit", "reset", "image", "checkbox", "radio", "file", "hidden", "password"].includes(type);
    }
    return el.isContentEditable || el.matches("[role=textbox],[role=combobox]");
  }

  function checkedState(el) {
    const tag = el.tagName?.toLowerCase();
    if (tag === "input") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "checkbox" || type === "radio") return Boolean(el.checked);
    }
    const aria = el.getAttribute?.("aria-checked");
    if (aria === "true") return true;
    if (aria === "false") return false;
    return undefined;
  }

  function sanitizeHrefHint(rawHref) {
    if (!rawHref) return "";
    try {
      const u = new URL(rawHref);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      const path = u.pathname || "/";
      const hint = u.origin === location.origin ? path : `${u.host}${path}`;
      return cleanText(hint, 80);
    } catch {
      return "";
    }
  }

  function frameOffset(el) {
    let x = 0;
    let y = 0;
    let doc = el?.ownerDocument;
    let depth = 0;
    while (doc && doc !== document && depth < 6) {
      const frameEl = doc.defaultView?.frameElement;
      if (!frameEl) break;
      const fr = frameEl.getBoundingClientRect();
      x += fr.left;
      y += fr.top;
      doc = frameEl.ownerDocument;
      depth++;
    }
    return { x, y };
  }

  function topRect(el) {
    const r = el.getBoundingClientRect();
    const off = frameOffset(el);
    return {
      left: r.left + off.x,
      top: r.top + off.y,
      right: r.right + off.x,
      bottom: r.bottom + off.y,
      width: r.width,
      height: r.height,
    };
  }

  function labelOf(el, cache, isInput) {
    const doc = el.ownerDocument || document;
    const root = el.getRootNode?.() || doc;
    const refs = (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/).slice(0, 8);
    const editable = "input,textarea,select,[contenteditable]:not([contenteditable=false])";
    const named = refs.filter(Boolean)
      .map(id => (typeof root.getElementById === "function" ? root.getElementById(id) : null) || doc.getElementById(id))
      .filter(node => visible(node, cache) && !node.closest(editable) && !node.querySelector(editable))
      .map(node => node.innerText?.trim().slice(0, 120)).filter(Boolean).join(" ");
    let associatedLabel = "";
    const tag = el.tagName?.toLowerCase();
    const needsLabelLookup = isInput || (tag === "input" && ["checkbox", "radio"].includes((el.getAttribute("type") || "").toLowerCase()));
    if (needsLabelLookup && el.id) {
      const esc = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(el.id) : el.id;
      const lbl = (typeof root.querySelector === "function" ? root.querySelector(`label[for="${esc}"]`) : null)
        || doc.querySelector(`label[for="${esc}"]`);
      if (lbl && visible(lbl, cache)) associatedLabel = lbl.innerText?.trim() || "";
    }
    if (needsLabelLookup && !associatedLabel) {
      const parentLabel = el.closest("label");
      if (parentLabel && visible(parentLabel, cache)) {
        const clone = parentLabel.cloneNode(true);
        clone.querySelectorAll?.(editable).forEach(n => n.remove());
        associatedLabel = clone.textContent?.trim() || "";
      }
    }
    const icon = !isInput ? el.querySelector("img[alt],svg") : null;
    const iconName = visible(icon, cache) && (icon.getAttribute("alt") || icon.querySelector("title")?.textContent);
    const buttonValue = tag === "input" && ["button", "submit", "reset"].includes((el.getAttribute("type") || "").toLowerCase())
      ? el.value?.trim()
      : "";
    const fallback = isInput
      ? (el.getAttribute("placeholder") || el.getAttribute("name") || el.title || "")
      : (el.innerText?.trim() || buttonValue || iconName || el.title || "");
    return cleanText(named || el.getAttribute("aria-label")?.trim() || associatedLabel || fallback, 120);
  }

  function scrollMetrics() {
    const height = Math.max(
      document.documentElement?.scrollHeight || 0,
      document.body?.scrollHeight || 0,
      innerHeight,
    );
    const y = Math.max(0, Math.round(window.scrollY || 0));
    const vh = Math.max(1, Math.round(innerHeight || 0));
    return {
      y,
      height: Math.round(height),
      viewportHeight: vh,
      atTop: y <= 2,
      atBottom: y + vh >= height - 2,
    };
  }

  function hitTestControl(el, localX, localY) {
    const doc = el.ownerDocument || document;
    const root = el.getRootNode?.();
    if (root && typeof root.elementFromPoint === "function") {
      const hit = root.elementFromPoint(localX, localY);
      if (hit && (el.contains(hit) || hit.contains(el))) return true;
    }
    let hit = doc.elementFromPoint(localX, localY);
    let depth = 0;
    while (hit && depth < 10) {
      if (el.contains(hit) || hit.contains(el)) return true;
      if (hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === "function") {
        const inner = hit.shadowRoot.elementFromPoint(localX, localY);
        if (!inner || inner === hit) break;
        hit = inner;
        depth++;
      } else {
        break;
      }
    }
    return false;
  }

  function inspect(el, cache) {
    if (!visible(el, cache) || el.matches(":disabled,[aria-disabled=true]") || isSensitiveField(el)) return;
    const isLink = el.matches("a[href],[role=link]");
    if (el.matches("a[href]") && el.protocol !== "http:" && el.protocol !== "https:") return;
    const isInput = !isLink && isEditableInput(el);
    const r = el.getBoundingClientRect();
    const win = viewOf(el);
    const tr = topRect(el);
    if (r.width < 2 || r.height < 2) return;
    if (tr.right <= 0 || tr.bottom <= 0 || tr.left >= innerWidth || tr.top >= innerHeight) return;
    const localX = (Math.max(0, r.left) + Math.min(win.innerWidth, r.right)) / 2;
    const localY = (Math.max(0, r.top) + Math.min(win.innerHeight, r.bottom)) / 2;
    if (!hitTestControl(el, localX, localY)) return;
    const role = isLink ? "link" : isInput ? "input" : "button";
    const label = labelOf(el, cache, isInput);
    if (!label) return;
    let value = "";
    if (isInput && !isSensitiveField(el)) {
      const rawVal = el.tagName?.toLowerCase() === "select"
        ? (el.selectedOptions?.[0]?.textContent || el.value || "")
        : el.isContentEditable
        ? (el.innerText || "")
        : (el.value || "");
      value = cleanText(rawVal, 80);
    }
    const href = el.matches("a[href]") ? el.href : "";
    const hrefHint = isLink ? sanitizeHrefHint(href) : "";
    const checked = checkedState(el);
    return {
      role,
      label,
      href,
      ...(hrefHint ? { hrefHint } : {}),
      ...(value ? { value } : {}),
      ...(checked !== undefined ? { checked } : {}),
    };
  }

  function sameOriginFrameDocument(iframe) {
    try {
      const doc = iframe.contentDocument;
      if (!doc || !doc.documentElement) return null;
      return doc;
    } catch {
      return null;
    }
  }

  function collectCandidates(root, out, state, depth) {
    if (!root || depth > 8 || state.visited >= 2500) return;
    const elements = root.querySelectorAll?.("*") || [];
    for (const el of elements) {
      if (state.visited >= 2500) break;
      if (el === overlayHost) continue;
      state.visited++;
      if (el.matches?.(CONTROL_SELECTOR)) out.push(el);
      if (el.shadowRoot) collectCandidates(el.shadowRoot, out, state, depth + 1);
      if (el.tagName?.toLowerCase() === "iframe") {
        const frameDoc = sameOriginFrameDocument(el);
        if (frameDoc) collectCandidates(frameDoc, out, state, depth + 1);
      }
    }
  }

  function extractReadableText(root, skip, cache, chunks, state, depth) {
    if (!root || depth > 8 || state.totalCollected > state.maxCollect) return;
    const doc = root.ownerDocument || (root.nodeType === 9 ? root : document);
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (state.totalCollected > state.maxCollect) break;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node === overlayHost) continue;
        if (node.shadowRoot && !node.matches?.(skip) && visible(node, cache)) {
          extractReadableText(node.shadowRoot, skip, cache, chunks, state, depth + 1);
        }
        if (node.tagName?.toLowerCase() === "iframe" && visible(node, cache)) {
          const frameDoc = sameOriginFrameDocument(node);
          const frameRoot = frameDoc?.querySelector("main,article,[role=main]") || frameDoc?.body;
          if (frameRoot) extractReadableText(frameRoot, skip, cache, chunks, state, depth + 1);
        }
        continue;
      }
      const parent = node.parentElement;
      if (!parent || parent === overlayHost || parent.closest(skip) || !visible(parent, cache)) continue;
      const text = cleanText(node.nodeValue, 1000);
      if (!text) continue;
      chunks.push(text);
      state.totalCollected += text.length + 1;
    }
  }

  // --- Isolated Visual Overlay (Telemetry Highlights, SoM Badges, Inspect Picker) ---

  function ensureOverlay() {
    if (overlayHost?.isConnected && overlayShadow) return overlayShadow;
    const host = document.createElement("div");
    host.id = "__cobun_browser_overlay__";
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;pointer-events:none;margin:0;padding:0;border:0;background:transparent;";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      .layer { position: fixed; inset: 0; pointer-events: none; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
      .action-ring {
        position: fixed; box-sizing: border-box; border-radius: 8px;
        border: 2px solid #c97a2b; background: rgba(201, 122, 43, 0.12);
        box-shadow: 0 0 0 4px rgba(201, 122, 43, 0.18), 0 6px 20px rgba(0, 0, 0, 0.16);
        transition: opacity 220ms ease; pointer-events: none;
      }
      .action-pill {
        position: fixed; display: inline-flex; align-items: center; gap: 5px;
        max-width: 260px; padding: 3px 9px; border-radius: 999px;
        background: rgba(28, 25, 23, 0.9); color: #fbfaf7;
        font-size: 11px; font-weight: 560; line-height: 1.35; letter-spacing: 0.01em;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.24); pointer-events: none;
      }
      .action-dot { width: 6px; height: 6px; border-radius: 999px; background: #e89b48; flex: none; }
      .som-box {
        position: fixed; box-sizing: border-box; border: 1.5px solid rgba(201, 122, 43, 0.85);
        border-radius: 4px; background: rgba(201, 122, 43, 0.06); pointer-events: none;
      }
      .som-tag {
        position: fixed; display: inline-flex; align-items: center; justify-content: center;
        min-width: 18px; height: 18px; padding: 0 4px; border-radius: 5px;
        background: #1c1917; color: #fff8ee; border: 1.5px solid #e89b48;
        font-size: 10.5px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35); pointer-events: none;
      }
      .pick-box {
        position: fixed; box-sizing: border-box; border: 2px solid #3f7d70;
        border-radius: 6px; background: rgba(63, 125, 112, 0.12);
        box-shadow: 0 0 0 1px rgba(255, 250, 244, 0.72), 0 4px 14px rgba(28, 25, 23, 0.12);
        pointer-events: none;
      }
      .pick-tip {
        position: fixed; max-width: 320px; padding: 4px 9px; border-radius: 7px;
        background: rgba(28, 25, 23, 0.92); color: #fbfaf7;
        border: 1px solid rgba(122, 179, 167, 0.36);
        font-size: 11px; font-weight: 520; line-height: 1.35;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        box-shadow: 0 8px 22px rgba(28, 25, 23, 0.26); pointer-events: none;
      }
      .pick-tip .dim { opacity: 0.72; margin-left: 6px; font-variant-numeric: tabular-nums; }
    `;
    const feedbackLayer = document.createElement("div");
    feedbackLayer.className = "layer";
    feedbackLayer.id = "feedback";
    const somLayer = document.createElement("div");
    somLayer.className = "layer";
    somLayer.id = "som";
    const pickerLayer = document.createElement("div");
    pickerLayer.className = "layer";
    pickerLayer.id = "picker";
    shadow.append(style, somLayer, feedbackLayer, pickerLayer);
    (document.documentElement || document.body)?.appendChild(host);
    overlayHost = host;
    overlayShadow = shadow;
    return shadow;
  }

  function cleanupOverlayIfEmpty() {
    if (!overlayShadow || !overlayHost) return;
    const ids = ["som", "feedback", "picker"];
    const hasAny = ids.some(id => (overlayShadow.getElementById(id)?.childElementCount || 0) > 0);
    if (!hasAny) {
      overlayHost.remove();
      overlayHost = null;
      overlayShadow = null;
    }
  }

  function showAgentFeedback(el, caption) {
    try {
      if (!el?.isConnected) return;
      const rect = topRect(el);
      if (rect.width < 2 || rect.height < 2) return;
      const shadow = ensureOverlay();
      const layer = shadow.getElementById("feedback");
      if (!layer) return;
      layer.replaceChildren();
      clearTimeout(feedbackTimer);

      const pad = 3;
      const ring = document.createElement("div");
      ring.className = "action-ring";
      ring.style.left = `${Math.max(0, rect.left - pad)}px`;
      ring.style.top = `${Math.max(0, rect.top - pad)}px`;
      ring.style.width = `${Math.min(innerWidth, rect.width + pad * 2)}px`;
      ring.style.height = `${Math.min(innerHeight, rect.height + pad * 2)}px`;

      const pill = document.createElement("div");
      pill.className = "action-pill";
      const dot = document.createElement("span");
      dot.className = "action-dot";
      pill.append(dot, document.createTextNode(cleanText(caption, 60)));
      const pillTop = rect.top >= 34 ? rect.top - 28 : Math.min(innerHeight - 28, rect.bottom + 6);
      const pillLeft = Math.max(8, Math.min(innerWidth - 220, rect.left));
      pill.style.left = `${pillLeft}px`;
      pill.style.top = `${Math.max(6, pillTop)}px`;

      layer.append(ring, pill);
      feedbackTimer = setTimeout(() => {
        ring.style.opacity = "0";
        pill.style.opacity = "0";
        feedbackTimer = setTimeout(() => {
          layer.replaceChildren();
          cleanupOverlayIfEmpty();
        }, 230);
      }, 950);
    } catch {
      // Never let visual feedback disrupt automation.
    }
  }

  function deepestActiveElement() {
    let active = document.activeElement;
    let depth = 0;
    while (active && depth < 8) {
      if (active.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
        depth++;
        continue;
      }
      if (active.tagName?.toLowerCase() === "iframe") {
        const frameDoc = sameOriginFrameDocument(active);
        if (frameDoc?.activeElement) {
          active = frameDoc.activeElement;
          depth++;
          continue;
        }
      }
      break;
    }
    return active || document.body || document.documentElement;
  }

  function buildSelectorPath(el) {
    const segments = [];
    let current = el;
    let depth = 0;
    while (current && current.nodeType === 1 && depth < 6) {
      const tag = current.tagName.toLowerCase();
      if (current.id && /^[a-zA-Z][\w-]{0,48}$/.test(current.id)) {
        segments.unshift(`${tag}#${current.id}`);
        break;
      }
      const testId = current.getAttribute?.("data-testid");
      if (testId && /^[\w.:-]{1,48}$/.test(testId)) {
        segments.unshift(`${tag}[data-testid="${testId}"]`);
        break;
      }
      const classes = Array.from(current.classList || [])
        .filter(c => /^[a-zA-Z_][\w-]{0,36}$/.test(c))
        .slice(0, 2);
      let seg = tag + (classes.length ? "." + classes.join(".") : "");
      const parent = current.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter(n => n.tagName === current.tagName);
        if (sameTag.length > 1) {
          seg += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
        }
      }
      segments.unshift(seg);
      if (current.parentElement) {
        current = current.parentElement;
      } else {
        const root = current.getRootNode?.();
        if (root?.host) {
          segments.unshift(">>>");
          current = root.host;
        } else {
          break;
        }
      }
      depth++;
    }
    return segments.join(" > ").replace(/\s*>\s*>>>\s*>\s*/g, " >>> ");
  }

  function elementAtPointDeep(clientX, clientY) {
    let hit = document.elementFromPoint(clientX, clientY);
    let x = clientX;
    let y = clientY;
    let depth = 0;
    while (hit && depth < 10) {
      if (hit === overlayHost) return null;
      if (hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === "function") {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
        depth++;
        continue;
      }
      if (hit.tagName?.toLowerCase() === "iframe") {
        const frameDoc = sameOriginFrameDocument(hit);
        if (!frameDoc) break;
        const fr = hit.getBoundingClientRect();
        x -= fr.left;
        y -= fr.top;
        const inner = frameDoc.elementFromPoint(x, y);
        if (!inner) break;
        hit = inner;
        depth++;
        continue;
      }
      break;
    }
    return hit;
  }

  function describePickedElement(el) {
    const tag = el.tagName?.toLowerCase() || "element";
    const id = el.id ? cleanText(el.id, 60) : "";
    const classes = Array.from(el.classList || []).map(c => cleanText(c, 40)).filter(Boolean).slice(0, 6);
    const rect = topRect(el);
    const win = viewOf(el);
    const cs = win.getComputedStyle(el);
    const sensitive = isSensitiveField(el) || Boolean(el.closest?.("input[type=password]"));
    const rawText = sensitive ? "" : cleanText(el.innerText || el.getAttribute?.("aria-label") || el.getAttribute?.("placeholder") || "", 160);
    const componentHint = cleanText(
      el.getAttribute?.("data-component")
      || el.getAttribute?.("data-source")
      || el.getAttribute?.("data-testid")
      || el.getAttribute?.("data-slot")
      || "",
      120,
    );
    return {
      url: location.origin + location.pathname,
      title: cleanText(document.title, 160),
      tag,
      ...(id ? { id } : {}),
      classes,
      role: cleanText(el.getAttribute?.("role") || "", 40),
      ariaLabel: sensitive ? "" : cleanText(el.getAttribute?.("aria-label") || "", 120),
      text: rawText,
      selector: cleanText(buildSelectorPath(el), 240),
      ...(componentHint ? { componentHint } : {}),
      rect: {
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      },
      styles: {
        display: cs.display,
        position: cs.position,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        padding: cs.padding,
        margin: cs.margin,
        borderRadius: cs.borderRadius,
      },
    };
  }

  // --- Public Isolated Automation & Inspect API ---

  globalThis.cobunObserve = () => {
    targets.clear();
    observedOrder = [];
    observedURL = location.href;
    const cache = new WeakMap();
    const candidates = [];
    collectCandidates(document, candidates, { visited: 0 }, 0);
    const controls = [];
    let truncated = 0;
    for (const el of candidates) {
      const info = inspect(el, cache);
      if (!info) continue;
      if (controls.length >= 48) {
        truncated++;
        continue;
      }
      const id = crypto.randomUUID();
      targets.set(id, { el, ...info });
      observedOrder.push(id);
      controls.push({
        id,
        label: info.label,
        role: info.role,
        ...(info.value ? { value: info.value } : {}),
        ...(info.hrefHint ? { href: info.hrefHint } : {}),
        ...(info.checked !== undefined ? { checked: info.checked } : {}),
      });
    }
    return {
      site: location.origin,
      url: location.origin + location.pathname,
      title: cleanText(document.title, 160),
      scroll: scrollMetrics(),
      truncated,
      controls,
    };
  };

  globalThis.cobunAnnotate = (show = true) => {
    if (!show) {
      if (overlayShadow) {
        overlayShadow.getElementById("som")?.replaceChildren();
        cleanupOverlayIfEmpty();
      }
      return { active: false };
    }
    const obs = globalThis.cobunObserve();
    const shadow = ensureOverlay();
    const somLayer = shadow.getElementById("som");
    if (!somLayer) return { active: false, annotations: [] };
    somLayer.replaceChildren();
    const annotations = [];
    obs.controls.forEach((ctrl, idx) => {
      const entry = targets.get(ctrl.id);
      if (!entry?.el?.isConnected) return;
      const r = topRect(entry.el);
      if (r.width < 2 || r.height < 2) return;
      const num = idx + 1;
      const box = document.createElement("div");
      box.className = "som-box";
      box.style.left = `${Math.max(0, r.left)}px`;
      box.style.top = `${Math.max(0, r.top)}px`;
      box.style.width = `${Math.min(innerWidth, r.width)}px`;
      box.style.height = `${Math.min(innerHeight, r.height)}px`;

      const tag = document.createElement("div");
      tag.className = "som-tag";
      tag.textContent = String(num);
      tag.style.left = `${Math.max(2, Math.min(innerWidth - 24, r.left - 2))}px`;
      tag.style.top = `${Math.max(2, Math.min(innerHeight - 20, r.top - 9))}px`;
      somLayer.append(box, tag);
      annotations.push({
        index: num,
        id: ctrl.id,
        role: ctrl.role,
        label: ctrl.label,
      });
    });
    return {
      active: true,
      count: annotations.length,
      annotations,
    };
  };

  globalThis.cobunClick = id => {
    const target = targets.get(id);
    targets.clear();
    observedOrder = [];
    const now = observedURL === location.href && target && inspect(target.el, new WeakMap());
    if (!now || now.label !== target.label || now.role !== target.role || now.href !== target.href) return false;
    showAgentFeedback(target.el, `CoBun · ${now.label}`);
    target.el.click();
    return now.label;
  };

  globalThis.cobunType = (id, text, options = {}) => {
    const target = targets.get(id);
    targets.clear();
    observedOrder = [];
    const now = observedURL === location.href && target && inspect(target.el, new WeakMap());
    if (
      !now
      || now.role !== "input"
      || now.label !== target.label
      || isSensitiveField(target.el)
      || typeof text !== "string"
    ) {
      return false;
    }
    const el = target.el;
    const nextText = text.slice(0, 4000);
    const shouldClear = options.clear !== false;
    showAgentFeedback(el, `CoBun · ${now.label}`);
    el.focus();
    const tag = el.tagName?.toLowerCase();
    if (tag === "select") {
      const opt = Array.from(el.options || []).find(
        o => o.value === nextText || cleanText(o.textContent, 120).toLowerCase() === nextText.trim().toLowerCase(),
      );
      if (!opt) return false;
      el.value = opt.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (tag === "input" || tag === "textarea") {
      const win = viewOf(el);
      const proto = tag === "textarea" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      const finalValue = shouldClear ? nextText : (el.value || "") + nextText;
      if (setter) setter.call(el, finalValue);
      else el.value = finalValue;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (el.isContentEditable) {
      el.textContent = shouldClear ? nextText : (el.textContent || "") + nextText;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      return false;
    }
    if (options.submit === true) {
      const down = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
      const notCancelled = el.dispatchEvent(down);
      el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true }));
      if (notCancelled && el.form) {
        if (typeof el.form.requestSubmit === "function") el.form.requestSubmit();
        else el.form.submit();
      }
    }
    return now.label;
  };

  globalThis.cobunPressKey = (rawKey, modifiers = {}) => {
    const key = rawKey === "Space" ? " " : String(rawKey || "");
    if (!ALLOWED_KEYS.has(key)) return false;
    const active = deepestActiveElement();
    if (!active || isSensitiveField(active)) return false;
    const codeMap = {
      " ": "Space",
      Enter: "Enter",
      Escape: "Escape",
      Tab: "Tab",
      ArrowUp: "ArrowUp",
      ArrowDown: "ArrowDown",
      ArrowLeft: "ArrowLeft",
      ArrowRight: "ArrowRight",
      Backspace: "Backspace",
      Home: "Home",
      End: "End",
      PageUp: "PageUp",
      PageDown: "PageDown",
    };
    const init = {
      key,
      code: codeMap[key] || key,
      shiftKey: Boolean(modifiers.shift),
      altKey: Boolean(modifiers.alt),
      ctrlKey: Boolean(modifiers.ctrl),
      metaKey: Boolean(modifiers.meta),
      bubbles: true,
      cancelable: true,
    };
    if (active !== document.body && active !== document.documentElement) {
      showAgentFeedback(active, `CoBun · ${rawKey}`);
    }
    const down = new KeyboardEvent("keydown", init);
    const notCancelled = active.dispatchEvent(down);
    if (key === "Enter" && notCancelled) {
      if (active.tagName?.toLowerCase() === "button" || active.matches?.("[role=button],a[href]")) {
        active.click();
      } else if (active.form) {
        if (typeof active.form.requestSubmit === "function") active.form.requestSubmit();
        else active.form.submit();
      }
    }
    active.dispatchEvent(new KeyboardEvent("keyup", init));
    return {
      ok: true,
      key: rawKey,
      target: cleanText(active.tagName?.toLowerCase() || "document", 32),
    };
  };

  globalThis.cobunScroll = (direction = "down", amount) => {
    targets.clear();
    observedOrder = [];
    const delta = Math.max(100, Math.min(4000, Number.isFinite(amount) ? Math.round(amount) : Math.round(innerHeight * 0.75)));
    if (direction === "top") window.scrollTo(0, 0);
    else if (direction === "bottom") window.scrollTo(0, document.documentElement?.scrollHeight || document.body?.scrollHeight || 0);
    else if (direction === "up") window.scrollBy(0, -delta);
    else window.scrollBy(0, delta);
    return scrollMetrics();
  };

  globalThis.cobunRead = (offset = 0, maxChars = 4000) => {
    const startOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const limit = Math.max(200, Math.min(6000, Math.floor(Number(maxChars) || 4000)));
    const root = document.querySelector("main,article,[role=main]") || document.body;
    if (!root) {
      return { site: location.origin, title: cleanText(document.title, 160), text: "", totalLength: 0, offset: 0, truncated: false };
    }
    const skip = "script,style,noscript,svg,template,input,textarea,select,[hidden],[inert],[aria-hidden=true]";
    const cache = new WeakMap();
    const chunks = [];
    extractReadableText(root, skip, cache, chunks, { totalCollected: 0, maxCollect: startOffset + limit + 2000 }, 0);
    const full = chunks.join(" ");
    const slice = full.slice(startOffset, startOffset + limit);
    return {
      site: location.origin,
      title: cleanText(document.title, 160),
      text: slice,
      totalLength: full.length,
      offset: startOffset,
      truncated: startOffset + slice.length < full.length,
    };
  };

  globalThis.cobunWait = (options = {}) => {
    const started = Date.now();
    const timeoutMs = Math.max(500, Math.min(10000, Math.floor(Number(options.timeoutMs) || 4000)));
    const needle = typeof options.text === "string" ? cleanText(options.text, 200).toLowerCase() : "";
    const goneNeedle = typeof options.gone === "string" ? cleanText(options.gone, 200).toLowerCase() : "";
    const hasText = target => {
      if (!target) return false;
      const read = globalThis.cobunRead(0, 6000);
      return read.text.toLowerCase().includes(target);
    };
    const isConditionMet = () => {
      if (needle) return hasText(needle);
      if (goneNeedle) return !hasText(goneNeedle);
      return false;
    };
    return new Promise(resolve => {
      let done = false;
      let observer;
      let poll;
      let quietTimer;
      let hardTimer;
      const finish = (matched, reason) => {
        if (done) return;
        done = true;
        observer?.disconnect();
        clearInterval(poll);
        clearTimeout(quietTimer);
        clearTimeout(hardTimer);
        resolve({
          matched,
          reason,
          elapsedMs: Date.now() - started,
          url: location.origin + location.pathname,
        });
      };
      if (needle || goneNeedle) {
        if (isConditionMet()) {
          finish(true, needle ? "text_visible" : "text_gone");
          return;
        }
        const check = () => {
          if (isConditionMet()) finish(true, needle ? "text_visible" : "text_gone");
        };
        if (typeof MutationObserver !== "undefined" && document.documentElement) {
          observer = new MutationObserver(check);
          observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
        }
        poll = setInterval(check, 200);
        hardTimer = setTimeout(() => finish(false, "timeout"), timeoutMs);
        return;
      }
      const scheduleQuiet = () => {
        clearTimeout(quietTimer);
        if (document.readyState === "complete") {
          quietTimer = setTimeout(() => finish(true, "settled"), 250);
        }
      };
      if (typeof MutationObserver !== "undefined" && document.documentElement) {
        observer = new MutationObserver(scheduleQuiet);
        observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      }
      if (document.readyState !== "complete") {
        window.addEventListener("load", scheduleQuiet, { once: true });
      }
      scheduleQuiet();
      hardTimer = setTimeout(() => finish(true, "timeout_settled"), timeoutMs);
    });
  };

  globalThis.cobunStopPicker = () => {
    if (!pickerActive) return false;
    pickerActive = false;
    if (pickerCleanup) {
      pickerCleanup();
      pickerCleanup = null;
    }
    if (overlayShadow) {
      clearTimeout(feedbackTimer);
      overlayShadow.getElementById("feedback")?.replaceChildren();
      overlayShadow.getElementById("picker")?.replaceChildren();
      cleanupOverlayIfEmpty();
    }
    return true;
  };

  globalThis.cobunFlashPicked = (caption = "Sent to CoBun") => {
    const el = lastPickedEl;
    lastPickedEl = null;
    if (!el?.isConnected) return false;
    showAgentFeedback(el, caption);
    return true;
  };

  function collectSameOriginWindows(win, out, depth) {
    if (!win || depth > 4 || out.length >= 16) return;
    out.push(win);
    let frames;
    try {
      frames = win.document?.querySelectorAll?.("iframe") || [];
    } catch {
      return;
    }
    for (const iframe of frames) {
      if (out.length >= 16) break;
      try {
        const childWin = iframe.contentWindow;
        const childDoc = iframe.contentDocument;
        if (childWin && childDoc?.documentElement) {
          collectSameOriginWindows(childWin, out, depth + 1);
        }
      } catch {
        // Cross-origin frame — skip safely.
      }
    }
  }

  function windowTopOffset(win) {
    let x = 0;
    let y = 0;
    let current = win;
    let depth = 0;
    while (current && current !== window && depth < 6) {
      try {
        const frameEl = current.frameElement;
        if (!frameEl) break;
        const fr = frameEl.getBoundingClientRect();
        x += fr.left;
        y += fr.top;
        current = frameEl.ownerDocument?.defaultView;
        depth++;
      } catch {
        break;
      }
    }
    return { x, y };
  }

  globalThis.cobunStartPicker = () => {
    globalThis.cobunStopPicker();
    lastPickedEl = null;
    pickerActive = true;
    const shadow = ensureOverlay();
    const layer = shadow.getElementById("picker");
    if (!layer) return false;
    const box = document.createElement("div");
    box.className = "pick-box";
    box.style.display = "none";
    const tip = document.createElement("div");
    tip.className = "pick-tip";
    tip.style.display = "none";
    layer.replaceChildren(box, tip);

    let currentEl = null;
    const postPicker = payload => {
      try {
        window.webkit?.messageHandlers?.cobunBrowserPicker?.postMessage(payload);
      } catch {
        // Ignore bridge errors.
      }
    };

    const renderHover = el => {
      if (!el || el === overlayHost || el === el.ownerDocument?.documentElement || el === el.ownerDocument?.body) {
        box.style.display = "none";
        tip.style.display = "none";
        currentEl = null;
        return;
      }
      currentEl = el;
      const r = topRect(el);
      if (r.width < 1 || r.height < 1) {
        box.style.display = "none";
        tip.style.display = "none";
        return;
      }
      box.style.display = "block";
      box.style.left = `${Math.max(0, r.left)}px`;
      box.style.top = `${Math.max(0, r.top)}px`;
      box.style.width = `${Math.min(innerWidth, r.width)}px`;
      box.style.height = `${Math.min(innerHeight, r.height)}px`;

      const tag = el.tagName?.toLowerCase() || "el";
      const idPart = el.id ? `#${cleanText(el.id, 24)}` : "";
      const clsPart = Array.from(el.classList || []).slice(0, 2).map(c => `.${cleanText(c, 24)}`).join("");
      tip.replaceChildren(
        document.createTextNode(`${tag}${idPart}${clsPart}`),
        Object.assign(document.createElement("span"), {
          className: "dim",
          textContent: `${Math.round(r.width)}×${Math.round(r.height)}`,
        }),
      );
      tip.style.display = "block";
      const tipTop = r.top >= 32 ? r.top - 28 : Math.min(innerHeight - 28, r.bottom + 6);
      const tipLeft = Math.max(6, Math.min(innerWidth - 220, r.left));
      tip.style.left = `${tipLeft}px`;
      tip.style.top = `${Math.max(6, tipTop)}px`;
    };

    const onKeyDown = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        globalThis.cobunStopPicker();
        postPicker({ kind: "cancelled" });
      }
    };
    const onBlock = event => {
      event.preventDefault();
      event.stopPropagation();
    };

    const boundWindows = [];
    const targetWindows = [];
    collectSameOriginWindows(window, targetWindows, 0);
    for (const targetWin of targetWindows) {
      try {
        const docEl = targetWin.document?.documentElement;
        const prevCursor = docEl?.style?.cursor || "";
        if (docEl?.style) docEl.style.cursor = "crosshair";
        const onMove = event => {
          const off = windowTopOffset(targetWin);
          const hit = elementAtPointDeep(event.clientX + off.x, event.clientY + off.y);
          renderHover(hit);
        };
        const onClick = event => {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation?.();
          const off = windowTopOffset(targetWin);
          const topX = event.clientX + off.x;
          const topY = event.clientY + off.y;
          const chosen = elementAtPointDeep(topX, topY) || currentEl;
          globalThis.cobunStopPicker();
          if (chosen) {
            lastPickedEl = chosen;
            const info = describePickedElement(chosen);
            info.point = { x: Math.max(0, Math.round(topX)), y: Math.max(0, Math.round(topY)) };
            postPicker({ kind: "picked", element: info });
          } else {
            postPicker({ kind: "cancelled" });
          }
        };
        targetWin.addEventListener("mousemove", onMove, true);
        targetWin.addEventListener("pointerdown", onBlock, true);
        targetWin.addEventListener("mousedown", onBlock, true);
        targetWin.addEventListener("click", onClick, true);
        targetWin.addEventListener("keydown", onKeyDown, true);
        boundWindows.push({ win: targetWin, docEl, prevCursor, onMove, onClick });
      } catch {
        // Skip detached or restricted frame windows.
      }
    }

    pickerCleanup = () => {
      for (const item of boundWindows) {
        try {
          if (item.docEl?.style) item.docEl.style.cursor = item.prevCursor;
          item.win.removeEventListener("mousemove", item.onMove, true);
          item.win.removeEventListener("pointerdown", onBlock, true);
          item.win.removeEventListener("mousedown", onBlock, true);
          item.win.removeEventListener("click", item.onClick, true);
          item.win.removeEventListener("keydown", onKeyDown, true);
        } catch {
          // Frame may have navigated away.
        }
      }
    };
    return true;
  };
})();
