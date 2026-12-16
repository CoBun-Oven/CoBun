// Runs in a WebKit isolated content world. The page and model cannot supply scripts.
(() => {
  const targets = new Map();
  let observedURL;
  let annotatedFrame;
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

  function pageAddress() {
    const address = location.origin + location.pathname;
    return address.length <= 2048 ? address : location.origin;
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
    return root?.defaultView?.frameElement || null;
  }

  function visible(el, cache) {
    if (!el?.isConnected) return false;
    const path = [];
    let result = true;
    for (let current = el; current; current = parentNodeAcrossShadow(current)) {
      const known = cache?.get(current);
      if (known !== undefined) {
        result = known;
        break;
      }
      path.push(current);
      const style = viewOf(current).getComputedStyle(current);
      if (current.matches("[inert],[hidden],[aria-hidden=true]") ||
          parseFloat(style.opacity) < 0.1 || style.visibility !== "visible" || style.display === "none") {
        result = false;
        break;
      }
    }
    for (const node of path) cache?.set(node, result);
    return result;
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

  function frameTransform(frame) {
    const rect = frame.getBoundingClientRect();
    const sx = rect.width / (frame.offsetWidth || 1);
    const sy = rect.height / (frame.offsetHeight || 1);
    return { x: rect.left + frame.clientLeft * sx, y: rect.top + frame.clientTop * sy, sx, sy };
  }

  function pagePoint(win, x, y) {
    for (let current = win; current && current !== window; current = current.parent) {
      const frame = current.frameElement;
      if (!frame) break;
      const t = frameTransform(frame);
      x = t.x + x * t.sx;
      y = t.y + y * t.sy;
    }
    return { x, y };
  }

  function topRect(el) {
    const r = el.getBoundingClientRect();
    const win = viewOf(el);
    const start = pagePoint(win, r.left, r.top);
    const end = pagePoint(win, r.right, r.bottom);
    return { left: start.x, top: start.y, right: end.x, bottom: end.y,
      width: end.x - start.x, height: end.y - start.y };
  }

  function readableLabel(el, limit) {
    let value = "";
    for (const text of readableChunks(el, false)) {
      value += text.slice(0, limit - value.length);
      if (value.length >= limit) break;
    }
    return value.slice(0, limit);
  }

  function labelOf(el, cache, isInput) {
    const doc = el.ownerDocument || document;
    const root = el.getRootNode?.() || doc;
    const refs = (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/).slice(0, 8);
    const editable = "input,textarea,select,[contenteditable]:not([contenteditable=false])";
    const named = refs.filter(Boolean)
      .map(id => (typeof root.getElementById === "function" ? root.getElementById(id) : null) || doc.getElementById(id))
      .filter(node => visible(node, cache) && !node.closest(editable))
      .map(node => readableLabel(node, 120)).filter(Boolean).join(" ");
    let associatedLabel = "";
    const tag = el.tagName?.toLowerCase();
    const needsLabelLookup = isInput || (tag === "input" && ["checkbox", "radio"].includes((el.getAttribute("type") || "").toLowerCase()));
    if (needsLabelLookup && el.id) {
      const esc = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(el.id) : el.id;
      const lbl = (typeof root.querySelector === "function" ? root.querySelector(`label[for="${esc}"]`) : null)
        || doc.querySelector(`label[for="${esc}"]`);
      if (lbl && visible(lbl, cache)) associatedLabel = readableLabel(lbl, 120);
    }
    if (needsLabelLookup && !associatedLabel) {
      const parentLabel = el.closest("label");
      if (parentLabel && visible(parentLabel, cache)) {
        associatedLabel = readableLabel(parentLabel, 120);
      }
    }
    const icon = !isInput ? el.querySelector("img[alt],svg") : null;
    const iconName = visible(icon, cache) && (icon.getAttribute("alt") || icon.querySelector("title")?.textContent);
    const buttonValue = tag === "input" && ["button", "submit", "reset"].includes((el.getAttribute("type") || "").toLowerCase())
      ? el.value?.trim()
      : "";
    const fallback = isInput
      ? (el.getAttribute("placeholder") || el.getAttribute("name") || el.title || "")
      : (readableLabel(el, 120) || buttonValue || iconName || el.title || "");
    return cleanText(named || el.getAttribute("aria-label")?.trim() || associatedLabel || fallback, 120);
  }

  function scrollViewportHeight(el) {
    return el === el.ownerDocument.scrollingElement ? viewOf(el).innerHeight : el.clientHeight;
  }

  function canScroll(el) {
    if (el.clientWidth < 2 || el.scrollHeight <= scrollViewportHeight(el) + 2 ||
        el.matches("textarea,select,input") || el.isContentEditable) return false;
    const win = viewOf(el);
    let overflow = win.getComputedStyle(el).overflowY;
    if (el === el.ownerDocument.scrollingElement) {
      if (overflow === "visible" && el.ownerDocument.body) {
        overflow = win.getComputedStyle(el.ownerDocument.body).overflowY;
      }
      return overflow !== "hidden" && overflow !== "clip";
    }
    return ["auto", "scroll", "overlay"].includes(overflow);
  }

  // Keep ordinary pages on their document scroller. In fixed-height app shells,
  // follow the content under the reading area's center to its enclosing scroll pane.
  function readingPane() {
    const root = document.scrollingElement || document.documentElement;
    if (canScroll(root)) return root;
    const main = readingRoot(document);
    const r = main?.getBoundingClientRect();
    const left = Math.max(0, r?.left ?? 0), right = Math.min(innerWidth, r?.right ?? innerWidth);
    const top = Math.max(0, r?.top ?? 0), bottom = Math.min(innerHeight, r?.bottom ?? innerHeight);
    const x = right > left ? (left + right) / 2 : innerWidth / 2;
    const y = bottom > top ? (top + bottom) / 2 : innerHeight / 2;
    for (let el = elementAtPointDeep(x, y); el; el = el.assignedSlot || parentNodeAcrossShadow(el)) {
      if (canScroll(el)) return el;
    }
    return root;
  }

  function scrollMetrics(el = readingPane()) {
    const vh = Math.max(1, Math.round(scrollViewportHeight(el)));
    const height = Math.max(el.scrollHeight, vh);
    const y = Math.max(0, Math.round(el.scrollTop));
    return { y, height, viewportHeight: vh, atTop: y <= 2, atBottom: y + vh >= height - 2 };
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
    const point = pagePoint(win, localX, localY);
    let hit = elementAtPointDeep(point.x, point.y);
    while (hit && hit !== el) hit = hit.assignedSlot || parentNodeAcrossShadow(hit);
    if (!hit) return;
    const role = isLink ? "link" : isInput ? "input" : "button";
    const label = labelOf(el, cache, isInput);
    if (!label) return;
    let value = "";
    let editValue;
    if (isInput) {
      const rawVal = el.tagName?.toLowerCase() === "select"
        ? (el.selectedOptions?.[0]?.textContent || el.value || "")
        : el.isContentEditable
        ? (el.innerText || "")
        : (el.value || "");
      value = cleanText(rawVal, 80);
      editValue = el.localName === "select"
        ? JSON.stringify(Array.from(el.selectedOptions, option => [option.index, option.value, option.label]))
        : rawVal;
    }
    const href = el.matches("a[href]") ? el.href : "";
    const hrefHint = isLink ? sanitizeHrefHint(href) : "";
    const checked = checkedState(el);
    return {
      role,
      label,
      href,
      editValue,
      frameURL: el.ownerDocument.URL,
      kind: el.type || el.getAttribute("role") || el.localName,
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

  function* candidates(root, depth = 0) {
    if (!root || depth > 8) return;
    const walker = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let el;
    while ((el = walker.nextNode())) {
      if (el === overlayHost) continue;
      if (el.matches(CONTROL_SELECTOR)) yield el;
      if (el.shadowRoot) yield* candidates(el.shadowRoot, depth + 1);
      if (el.localName === "iframe") yield* candidates(sameOriginFrameDocument(el), depth + 1);
    }
  }

  const unreadable = "script,style,noscript,svg,template,input,textarea,select,[contenteditable]:not([contenteditable=false])";

  function readingRoot(doc) {
    for (const selector of ["main,[role=main]", "article"]) {
      let first;
      for (const el of doc.querySelectorAll(selector)) {
        if (first?.contains(el) || el.closest(unreadable) || !visible(el)) continue;
        // Let the composed traversal decide what is rendered in collapsed or unboxed subtrees.
        if (first || el.closest("details:not([open])") || !el.getClientRects().length) return doc.body;
        first = el;
      }
      if (first) return first;
    }
    return doc.body;
  }

  // Keep source whitespace between inline runs, and separate adjacent rendered blocks.
  // The same stream drives excerpts, labels and waits, including through slots and frames.
  function* readableChunks(root, articleOnly) {
    if (!root || root.closest(unreadable)) return;
    const cache = new WeakMap();
    const stack = [{ children: [root].values(), boundary: false }];
    let pendingSpace = false, hasText = false;
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const step = frame.children.next();
      if (step.done) {
        if (frame.boundary) pendingSpace = true;
        stack.pop();
        continue;
      }
      const node = step.value;
      if (node.nodeType === Node.TEXT_NODE) {
        const raw = node.nodeValue.replace(/[\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ");
        if (raw.startsWith(" ")) pendingSpace = true;
        const text = raw.trim();
        if (text) {
          yield hasText && pendingSpace ? " " + text : text;
          hasText = true;
          pendingSpace = raw.endsWith(" ");
        }
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || node === overlayHost ||
          node.matches(unreadable) || !visible(node, cache)) continue;
      const display = viewOf(node).getComputedStyle(node).display;
      const boundary = node.localName === "br" || node.localName === "iframe" ||
        !(display === "contents" || display.startsWith("inline") || display === "ruby" || display.startsWith("ruby-"));
      if (boundary) pendingSpace = true;
      let children = node.shadowRoot?.childNodes || node.childNodes;
      if (node.localName === "iframe") {
        const doc = sameOriginFrameDocument(node);
        const frameRoot = doc && (articleOnly ? readingRoot(doc) : doc.body);
        children = frameRoot ? [frameRoot] : [];
      } else if (node.localName === "slot") {
        const assigned = node.assignedNodes();
        if (assigned.length) children = assigned;
      } else if (node.localName === "details" && !node.open) {
        const summary = node.querySelector(":scope > summary");
        children = summary ? [summary] : [];
      }
      if (children.length) stack.push({ children: children.values(), boundary });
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
        const t = frameTransform(hit);
        if (!t.sx || !t.sy) break;
        x = (x - t.x) / t.sx;
        y = (y - t.y) / t.sy;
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
      url: pageAddress(),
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

  function matchesObservation(target, cache) {
    if (!target || observedURL !== location.href) return false;
    const current = inspect(target.el, cache);
    return Boolean(current && current.kind === target.kind && current.role === target.role &&
      current.label === target.label && current.href === target.href && current.frameURL === target.frameURL &&
      current.checked === target.checked && current.editValue === target.editValue && current.value === target.value);
  }

  function rememberControl(el, info, extra = {}) {
    const id = crypto.randomUUID();
    targets.set(id, { el, ...info, ...extra });
    return id;
  }

  function submitDestination(button, form) {
    const attribute = (name) => Element.prototype.getAttribute.call(form, name);
    return JSON.stringify([button.ownerDocument.baseURI, button.getAttribute("formaction") ?? attribute("action"),
      button.getAttribute("formmethod") ?? attribute("method"), button.getAttribute("formtarget") ?? attribute("target"),
      button.getAttribute("formenctype") ?? attribute("enctype"), button.name, button.value]);
  }

  function freshSubmitControls(field, form) {
    const cache = new WeakMap();
    const info = inspect(field, cache);
    if (!info || !form?.isConnected || (field.form || field.closest("form")) !== form) return [];
    const edited = { el: field, ...info };
    const controls = [];
    const elements = Object.getOwnPropertyDescriptor(viewOf(field).HTMLFormElement.prototype, "elements").get.call(form);
    for (const button of elements) {
      if (button.type !== "submit" || !button.matches("button,input") || button.form !== form) continue;
      const info = inspect(button, cache);
      if (!info || info.role !== "button") continue;
      const id = rememberControl(button, info, { form, edited, destination: submitDestination(button, form) });
      controls.push({ id, label: info.label });
      if (controls.length === 3) break;
    }
    return controls;
  }

  // Return only measurements. No page text, field values, screenshots or action IDs.
  globalThis.cobunLayout = () => {
    targets.clear();
    annotatedFrame = null;
    const cache = new WeakMap();
    const width = innerWidth, height = innerHeight;
    let sampled = 0, scanned = 0, clipped = 0, covered = 0, truncated = false;
    for (const el of candidates(document)) {
      if (++scanned > 512 || sampled >= 96) { truncated = true; break; }
      if (!visible(el, cache) || el.matches(":disabled,[aria-disabled=true]") || isSensitiveField(el)) continue;
      const r = topRect(el);
      if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= height || r.left >= width || r.right <= 0) continue;
      sampled++;
      if (r.left < -1 || r.right > width + 1) clipped++;
      const x = (Math.max(0, r.left) + Math.min(width, r.right)) / 2;
      const y = (Math.max(0, r.top) + Math.min(height, r.bottom)) / 2;
      let hit = elementAtPointDeep(x, y);
      while (hit && hit !== el) hit = hit.assignedSlot || parentNodeAcrossShadow(hit);
      if (!hit) covered++;
    }
    const root = document.scrollingElement || document.documentElement;
    return { width, height, overflowX: Math.max(0, root.scrollWidth - root.clientWidth), sampled, clipped, covered, truncated };
  };

  globalThis.cobunObserve = (options = {}) => {
    const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
    const limit = Math.max(1, Math.min(48, Math.floor(Number(options.limit) || 48)));
    const query = cleanText(options.query, 160).toLowerCase();
    let matches = 0;
    targets.clear();
    annotatedFrame = null;
    observedURL = location.href;
    const cache = new WeakMap();
    const controls = [];
    let truncated = 0;
    for (const el of candidates(document)) {
      const info = inspect(el, cache);
      if (!info || (query && !info.label.toLowerCase().includes(query))) continue;
      if (matches++ < offset) continue;
      if (controls.length >= limit) {
        truncated++;
        continue;
      }
      const id = rememberControl(el, info);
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
      url: pageAddress(),
      title: cleanText(document.title, 160),
      scroll: scrollMetrics(),
      truncated,
      ...(offset || options.limit || query ? { offset } : {}),
      ...(truncated ? { nextOffset: offset + controls.length } : {}),
      controls,
    };
  };

  globalThis.cobunAnnotate = (show = true) => {
    if (!show) {
      annotatedFrame = null;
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
    const positions = new Map();
    obs.controls.forEach((ctrl, idx) => {
      const entry = targets.get(ctrl.id);
      if (!entry?.el?.isConnected) return;
      const r = topRect(entry.el);
      if (r.width < 2 || r.height < 2) return;
      positions.set(ctrl.id, r);
      const num = idx + 1;
      const box = document.createElement("div");
      box.className = "som-box";
      box.style.left = `${Math.max(0, r.left)}px`;
      box.style.top = `${Math.max(0, r.top)}px`;
      box.style.width = `${Math.min(innerWidth, r.right) - Math.max(0, r.left)}px`;
      box.style.height = `${Math.min(innerHeight, r.bottom) - Math.max(0, r.top)}px`;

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
    annotatedFrame = { positions, width: innerWidth, height: innerHeight };
    return {
      active: true,
      count: annotations.length,
      annotations,
    };
  };

  // Validate the labels against the page after WebKit captures the pixels. Only a
  // successful capture leaves numbered handles available for the next action.
  globalThis.cobunFinishAnnotations = () => {
    const frame = annotatedFrame;
    let valid = Boolean(frame && overlayHost?.isConnected && observedURL === location.href &&
      frame.width === innerWidth && frame.height === innerHeight && frame.positions.size === targets.size);
    if (valid) {
      const cache = new WeakMap();
      for (const [id, previous] of frame.positions) {
        const target = targets.get(id);
        if (!matchesObservation(target, cache)) { valid = false; break; }
        const current = topRect(target.el);
        if (["left", "top", "right", "bottom"].some(key => Math.abs(current[key] - previous[key]) > 0.5)) {
          valid = false;
          break;
        }
      }
    }
    globalThis.cobunAnnotate(false);
    if (!valid) targets.clear();
    return valid;
  };

  globalThis.cobunClick = id => {
    const target = targets.get(id);
    targets.clear();
    const cache = new WeakMap();
    if (!matchesObservation(target, cache)) return false;
    if (target.form && (target.el.form !== target.form ||
        (target.edited.el.form || target.edited.el.closest("form")) !== target.form ||
        submitDestination(target.el, target.form) !== target.destination ||
        !matchesObservation(target.edited, cache))) return false;
    showAgentFeedback(target.el, `CoBun · ${target.label}`);
    target.el.click();
    return target.label;
  };

  globalThis.cobunType = (id, text, options = {}) => {
    const target = targets.get(id);
    targets.clear();
    if (!matchesObservation(target, new WeakMap()) || target.role !== "input" ||
        target.el.matches("[readonly],[aria-readonly=true]") || typeof text !== "string") return false;
    const el = target.el;
    const form = el.form || el.closest("form");
    const nextText = text.slice(0, 4000);
    const shouldClear = options.clear !== false;
    el.focus();
    if (!matchesObservation(target, new WeakMap()) || el.matches("[readonly],[aria-readonly=true]")) return false;
    const tag = el.tagName?.toLowerCase();
    if (tag === "select") {
      const options = Array.from(el.options);
      const byValue = options.filter(option => option.value === nextText);
      const matches = byValue.length ? byValue : options.filter(option =>
        cleanText(option.label).toLowerCase() === nextText.trim().toLowerCase());
      if (matches.length !== 1 || matches[0].matches(":disabled")) return false;
      const option = matches[0];
      if (el.multiple && !shouldClear) option.selected = true;
      else el.selectedIndex = option.index;
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (tag === "input" || tag === "textarea") {
      const win = viewOf(el);
      const proto = tag === "textarea" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      const finalValue = shouldClear ? nextText : (el.value || "") + nextText;
      // Validate WebKit's type-specific normalization without touching the current value.
      if (el.maxLength >= 0 && finalValue.length > el.maxLength) return false;
      const probe = el.cloneNode(false);
      probe.value = finalValue;
      if (probe.value !== finalValue.replace(/\r\n?/g, "\n")) return false;
      if (setter) setter.call(el, finalValue);
      else el.value = finalValue;
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (el.isContentEditable) {
      if (shouldClear) el.textContent = nextText;
      else el.append(el.ownerDocument.createTextNode(nextText));
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    } else {
      return false;
    }
    showAgentFeedback(el, `CoBun · ${target.label}`);
    if (options.submit === true) {
      const down = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
      const notCancelled = el.dispatchEvent(down);
      el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true }));
      if (notCancelled && el.form) {
        if (typeof el.form.requestSubmit === "function") el.form.requestSubmit();
        else el.form.submit();
      }
    } else if (options.includeSubmitControls && form && observedURL === location.href &&
               el.ownerDocument.URL === target.frameURL) {
      try {
        const submitControls = freshSubmitControls(el, form);
        if (submitControls.length) return { ok: true, label: target.label, site: location.origin, submitControls };
      } catch {
        // The edit already happened. A form re-render must not turn it into a retryable write.
        targets.clear();
      }
    }
    return target.label;
  };

  globalThis.cobunPressKey = (rawKey, modifiers = {}) => {
    const key = rawKey === "Space" ? " " : String(rawKey || "");
    if (!ALLOWED_KEYS.has(key)) return false;
    const active = deepestActiveElement();
    if (!active || isSensitiveField(active)) return false;
    const init = {
      key,
      code: key === " " ? "Space" : key,
      shiftKey: Boolean(modifiers.shift),
      altKey: Boolean(modifiers.alt),
      ctrlKey: Boolean(modifiers.ctrl),
      metaKey: Boolean(modifiers.meta),
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    if (active !== document.body && active !== document.documentElement) {
      showAgentFeedback(active, `CoBun · ${rawKey}`);
    }
    const keyboard = viewOf(active).KeyboardEvent;
    const allowDefault = active.dispatchEvent(new keyboard("keydown", init));
    const plain = !init.ctrlKey && !init.altKey && !init.metaKey && !init.shiftKey;
    const button = active.matches("button,input[type=button],input[type=submit],input[type=reset]");
    if (allowDefault && plain && key === "Enter") {
      if (button || active.matches("a[href],[role=button]")) {
        active.click();
      } else if (active.matches("textarea") || active.isContentEditable) {
        if (!active.readOnly) active.ownerDocument.execCommand("insertLineBreak");
      } else if (active.form && active.matches("input") &&
                 ["text", "search", "email", "url", "tel", "number"].includes(active.type)) {
        const submitter = Array.from(active.form.elements).find(control => control.type === "submit");
        if (submitter) {
          if (!submitter.matches(":disabled")) submitter.click();
        } else {
          active.form.requestSubmit();
        }
      }
    }
    const allowKeyUp = active.dispatchEvent(new keyboard("keyup", init));
    if (allowDefault && allowKeyUp && plain && key === " " &&
        (button || active.matches("input[type=checkbox],input[type=radio]"))) active.click();
    return {
      ok: true,
      key: rawKey,
      target: cleanText(active.tagName?.toLowerCase() || "document", 32),
    };
  };

  globalThis.cobunScroll = (direction = "down", amount) => {
    targets.clear();
    const pane = readingPane();
    const delta = Math.max(100, Math.min(4000, Math.round(Number.isFinite(amount) ? amount : scrollViewportHeight(pane) * 0.75)));
    const top = direction === "top" ? 0 : direction === "bottom" ? pane.scrollHeight :
      pane.scrollTop + (direction === "up" ? -delta : delta);
    pane.scrollTo({ top, behavior: "instant" });
    return scrollMetrics(pane);
  };

  globalThis.cobunRead = (offset = 0, maxChars, query = "") => {
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    const needle = cleanText(query, 160);
    const limit = Math.max(200, Math.min(6000, Math.floor(Number(maxChars) || (needle ? 600 : 4000))));
    const pattern = needle ? new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "igu") : null;
    const before = Math.min(160, Math.floor(limit / 3), limit - needle.length);
    let matchOffset = null, nextSearchOffset;
    let offsetInPage = start, totalLength = 0, text = "", tail = "";
    for (const chunk of readableChunks(readingRoot(document), true)) {
      let base = totalLength;
      totalLength += chunk.length;
      let available = chunk;
      if (pattern && matchOffset === null) {
        // Retain only the context needed for a match spanning a chunk boundary.
        available = tail + chunk;
        base -= tail.length;
        pattern.lastIndex = Math.max(0, start - base);
        const hit = totalLength > start ? pattern.exec(available) : null;
        if (!hit) {
          tail = available.slice(-(before + needle.length));
          continue;
        }
        matchOffset = base + hit.index;
        nextSearchOffset = matchOffset + hit[0].length;
        offsetInPage = Math.max(0, matchOffset - before);
        tail = "";
      }
      const from = Math.max(0, offsetInPage - base);
      const to = Math.min(available.length, offsetInPage + limit - base);
      if (from < to) text += available.slice(from, to);
    }
    return {
      site: location.origin, url: pageAddress(), title: cleanText(document.title, 160),
      text, totalLength, offset: offsetInPage,
      truncated: (!pattern || matchOffset !== null) && offsetInPage + text.length < totalLength,
      ...(pattern ? { matchOffset, ...(nextSearchOffset !== undefined ? { nextSearchOffset } : {}) } : {}),
    };
  };

  globalThis.cobunWait = (options = {}) => {
    const started = Date.now();
    const timeoutMs = Math.max(500, Math.min(10000, Math.floor(Number(options.timeoutMs) || 4000)));
    const needle = typeof options.text === "string" ? cleanText(options.text, 200).toLowerCase() : "";
    const goneNeedle = typeof options.gone === "string" ? cleanText(options.gone, 200).toLowerCase() : "";
    const isConditionMet = () => {
      let found = !needle;
      let tail = "";
      const overlap = Math.max(needle.length, goneNeedle.length) - 1;
      for (const text of readableChunks(document.body, false)) {
        const chunk = tail + text.toLowerCase();
        if (goneNeedle && chunk.includes(goneNeedle)) return false;
        if (!found && chunk.includes(needle)) found = true;
        if (found && !goneNeedle) return true;
        tail = overlap > 0 ? chunk.slice(-overlap) : "";
      }
      return found;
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
          url: pageAddress(),
        });
      };
      if (needle || goneNeedle) {
        const reason = needle && goneNeedle ? "conditions_met" : needle ? "text_visible" : "text_gone";
        const check = () => {
          if (isConditionMet()) finish(true, reason);
        };
        check();
        if (!done) {
          // Polling also sees frame and shadow changes outside the main document's observer.
          poll = setInterval(check, 150);
          hardTimer = setTimeout(() => {
            check();
            if (!done) finish(false, "timeout");
          }, timeoutMs);
        }
        return;
      }
      const watched = new WeakSet();
      // A document observer cannot see inside frame documents or shadow roots. Discover new
      // roots again before confirming quiet, including shadows attached without a DOM mutation.
      const watchRoots = () => {
        let ready = true;
        const roots = [document];
        while (roots.length) {
          const root = roots.pop();
          if (!watched.has(root)) {
            watched.add(root);
            observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
            ready = false;
          }
          if (root.nodeType === Node.DOCUMENT_NODE && root.readyState !== "complete") ready = false;
          const walker = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
          let el;
          while ((el = walker.nextNode())) {
            if (el.shadowRoot) roots.push(el.shadowRoot);
            if (el.localName === "iframe") {
              const frameDoc = sameOriginFrameDocument(el);
              if (frameDoc) roots.push(frameDoc);
            }
          }
        }
        return ready;
      };
      const scheduleQuiet = () => {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(() => {
          if (watchRoots()) finish(true, "settled");
          else scheduleQuiet();
        }, 250);
      };
      observer = new MutationObserver(scheduleQuiet);
      watchRoots();
      scheduleQuiet();
      hardTimer = setTimeout(() => finish(false, "timeout"), timeoutMs);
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

  globalThis.cobunStartPicker = (pickId) => {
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
        window.webkit?.messageHandlers?.cobunBrowserPicker?.postMessage({ ...payload, pickId });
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
      box.style.width = `${Math.min(innerWidth, r.right) - Math.max(0, r.left)}px`;
      box.style.height = `${Math.min(innerHeight, r.bottom) - Math.max(0, r.top)}px`;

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
          const { x, y } = pagePoint(targetWin, event.clientX, event.clientY);
          const hit = elementAtPointDeep(x, y);
          renderHover(hit);
        };
        const onClick = event => {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation?.();
          const { x: topX, y: topY } = pagePoint(targetWin, event.clientX, event.clientY);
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
