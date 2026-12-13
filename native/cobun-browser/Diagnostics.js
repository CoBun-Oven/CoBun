// Read-only diagnostic forwarder running in the page world. Never holds automation handles.
(() => {
  if (globalThis.__cobunDiagnosticsInstalled) return;
  Object.defineProperty(globalThis, "__cobunDiagnosticsInstalled", { value: true });

  const handler = window.webkit?.messageHandlers?.cobunBrowserDiagnostics;
  if (!handler || typeof handler.postMessage !== "function") return;

  let sent = 0;
  const MAX_PER_PAGE = 60;

  function clean(raw, max) {
    return String(raw ?? "")
      .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  function stripUrl(raw) {
    if (!raw) return "";
    try {
      const u = new URL(String(raw), location.href);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return clean(`${u.origin}${u.pathname}`, 240);
    } catch {
      return "";
    }
  }

  function cleanSourcePath(raw, line, col) {
    const base = String(raw || "")
      .replace(/^webpack-internal:\/\/\/(\([^)]+\)\/)?/i, "")
      .replace(/^file:\/\//i, "")
      .replace(/[?#].*$/, "")
      .trim();
    if (!base || base.includes("node_modules")) return "";
    const suffix = Number.isFinite(line) && line > 0
      ? `:${Math.floor(line)}${Number.isFinite(col) && col > 0 ? `:${Math.floor(col)}` : ""}`
      : "";
    return clean(base + suffix, 180);
  }

  function hitDeepElement(clientX, clientY) {
    let hit = document.elementFromPoint(clientX, clientY);
    let x = clientX;
    let y = clientY;
    for (let depth = 0; hit && depth < 10; depth++) {
      if (hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === "function") {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
        continue;
      }
      if (hit.tagName && hit.tagName.toLowerCase() === "iframe") {
        try {
          const doc = hit.contentDocument;
          if (!doc) break;
          const fr = hit.getBoundingClientRect();
          if (!fr.width || !fr.height) break;
          x = (x - fr.left) * hit.offsetWidth / fr.width - hit.clientLeft;
          y = (y - fr.top) * hit.offsetHeight / fr.height - hit.clientTop;
          const inner = doc.elementFromPoint(x, y);
          if (!inner) break;
          hit = inner;
          continue;
        } catch {
          break;
        }
      }
      break;
    }
    return hit;
  }

  function inspectReactFiber(el) {
    const keys = Object.keys(el || {});
    const fiberKey = keys.find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
    );
    if (!fiberKey) return null;
    let fiber = el[fiberKey];
    let component = "";
    let source = "";
    for (let hops = 0; fiber && hops < 18; hops++) {
      const t = fiber.type;
      if (!component && t && typeof t !== "string") {
        const name = clean(
          t.displayName || t.name || t.render?.displayName || t.render?.name || "",
          80,
        );
        if (name && name.length > 1 && /^[A-Z]/.test(name)) {
          component = name;
        }
      }
      if (!source && fiber._debugSource?.fileName) {
        source = cleanSourcePath(
          fiber._debugSource.fileName,
          fiber._debugSource.lineNumber,
          fiber._debugSource.columnNumber,
        );
      }
      if (!source && typeof fiber._debugStack?.stack === "string") {
        const lines = fiber._debugStack.stack.split("\n");
        for (const ln of lines) {
          const m = ln.match(/(?:https?:\/\/[^/\s)]+|file:\/\/)?([^\s():]+\.(?:tsx|jsx|ts|js|mjs)):(\d+)(?::(\d+))?/);
          if (m && m[1] && !m[1].includes("node_modules")) {
            source = cleanSourcePath(m[1], Number(m[2]), Number(m[3]));
            if (source) break;
          }
        }
      }
      if (component && source) break;
      fiber = fiber._debugOwner || fiber.return;
    }
    return component || source ? { ...(component ? { component } : {}), ...(source ? { source } : {}) } : null;
  }

  function inspectVueOrSvelte(el) {
    for (let cur = el, depth = 0; cur && depth < 8; cur = cur.parentElement, depth++) {
      const svelteLoc = cur.__svelte_meta?.loc;
      if (svelteLoc?.file) {
        const source = cleanSourcePath(svelteLoc.file, (svelteLoc.line ?? 0) + 1, (svelteLoc.char ?? 0) + 1);
        if (source) return { source };
      }
      let vue = cur.__vueParentComponent;
      for (let hops = 0; vue && hops < 8; hops++, vue = vue.parent) {
        const type = vue.type;
        if (!type) continue;
        const component = clean(type.__name || type.name || "", 80);
        const source = type.__file ? cleanSourcePath(type.__file) : "";
        if (component || source) {
          return { ...(component ? { component } : {}), ...(source ? { source } : {}) };
        }
      }
    }
    return null;
  }

  // Read-only local dev-mode component/source lookup (called only on localhost by the desktop host).
  Object.defineProperty(globalThis, "__cobunInspectSourceAt", {
    configurable: false,
    enumerable: false,
    value: function (clientX, clientY) {
      try {
        if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
        const el = hitDeepElement(clientX, clientY);
        if (!el) return null;
        return inspectReactFiber(el) || inspectVueOrSvelte(el);
      } catch {
        return null;
      }
    },
  });

  function emit(level, source, message, extra) {
    if (sent >= MAX_PER_PAGE) return;
    const text = clean(message, 400);
    if (!text) return;
    sent++;
    try {
      handler.postMessage({
        level,
        source,
        message: text,
        timestamp: Date.now(),
        ...(extra || {}),
      });
    } catch {
      // Ignore bridge errors during unload.
    }
  }

  function formatArgs(args) {
    return Array.from(args)
      .slice(0, 6)
      .map((item) => {
        if (item instanceof Error) return item.stack || item.message || String(item);
        if (typeof item === "string") return item;
        try {
          return JSON.stringify(item);
        } catch {
          return String(item);
        }
      })
      .join(" ");
  }

  for (const level of ["error", "warn"]) {
    const orig = console[level];
    if (typeof orig !== "function") continue;
    console[level] = function (...args) {
      emit(level, "console", formatArgs(args));
      return orig.apply(this, args);
    };
  }

  window.addEventListener("error", (event) => {
    const target = event.target;
    if (target && target !== window && target.nodeType === 1) {
      const tag = String(target.tagName || "resource").toLowerCase();
      const rawSrc = target.currentSrc || target.src || target.href || "";
      const safeUrl = stripUrl(rawSrc);
      if (safeUrl) {
        emit("network", "resource", `Failed to load <${tag}> ${safeUrl}`, {
          url: safeUrl,
          status: 0,
        });
      }
      return;
    }
    const loc = event.filename ? `${stripUrl(event.filename)}:${event.lineno || 0}:${event.colno || 0}` : "";
    const msg = event.error?.stack || event.message || "Uncaught page error";
    emit("error", "exception", msg, loc ? { url: loc } : undefined);
  }, true);

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason || "Unhandled promise rejection");
    emit("error", "unhandledrejection", msg);
  });

  if (typeof window.fetch === "function") {
    const origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      const started = Date.now();
      const reqUrl = typeof input === "string" ? input : input?.url || "";
      const safeUrl = stripUrl(reqUrl);
      const method = String(init?.method || (typeof input === "object" && input?.method) || "GET").toUpperCase().slice(0, 12);
      return origFetch(input, init).then(
        (response) => {
          if (response && response.status >= 400) {
            const durationMs = Math.max(0, Date.now() - started);
            emit("network", "fetch", `${method} ${response.status} ${safeUrl || "request"} (${durationMs}ms)`, {
              url: safeUrl,
              status: response.status,
              durationMs,
            });
          }
          return response;
        },
        (error) => {
          const durationMs = Math.max(0, Date.now() - started);
          emit("network", "fetch", `${method} failed: ${clean(error?.message || error, 160)} ${safeUrl} (${durationMs}ms)`, {
            url: safeUrl,
            status: 0,
            durationMs,
          });
          throw error;
        },
      );
    };
  }

  if (typeof XMLHttpRequest === "function") {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__cobunMethod = String(method || "GET").toUpperCase().slice(0, 12);
      this.__cobunUrl = stripUrl(url);
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      const started = Date.now();
      this.addEventListener("loadend", () => {
        if (this.status === 0 || this.status >= 400) {
          const durationMs = Math.max(0, Date.now() - started);
          emit("network", "xhr", `${this.__cobunMethod || "GET"} ${this.status} ${this.__cobunUrl || "request"} (${durationMs}ms)`, {
            url: this.__cobunUrl || "",
            status: this.status,
            durationMs,
          });
        }
      });
      return origSend.apply(this, arguments);
    };
  }
})();
