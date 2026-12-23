import type { bindHoverCards } from "./WebUiHoverCards.js";

/** Preview and jump to prompts from the left margin of the conversation. */
export function bindMessageOutline(createHover: ReturnType<typeof bindHoverCards>): void {
  const messagesEl = document.getElementById("messages");
  const scrollEl = document.getElementById("messageScroll");
  const conversationEl = scrollEl?.parentElement;
  if (!messagesEl || !scrollEl || !conversationEl) return;

  const lang = document.documentElement.lang || "en";
  const label = lang.startsWith("zh")
    ? lang.includes("TW") || lang.includes("Hant")
      ? "快速跳轉到先前訊息"
      : "快速跳转到前面的消息"
    : "Jump to your earlier messages";

  const nav = document.createElement("nav");
  nav.id = "messageOutline";
  nav.className = "message-outline";
  nav.setAttribute("aria-label", label);
  nav.hidden = true;

  const rail = document.createElement("div");
  rail.className = "message-outline-rail";

  // Keep the preview outside the scrolling, masked ticks.
  const preview = document.createElement("div");
  preview.className = "message-outline-preview";
  preview.setAttribute("role", "tooltip");
  preview.dir = "auto";
  preview.hidden = true;
  const hover = createHover(() => hidePreview());
  function hidePreview() {
    hover.clear();
    preview.hidden = true;
    preview.textContent = "";
  }
  function showPreview(tick: HTMLElement, entry: { el: HTMLElement; prompt: string }) {
    hover.enter();
    const question = document.createElement("div");
    question.textContent = entry.prompt;
    preview.replaceChildren(question);
    // Read only rendered answers in this turn, excluding thought and tool disclosures.
    for (
      let el = entry.el.nextElementSibling;
      el && !el.matches(".message.user");
      el = el.nextElementSibling
    ) {
      if (!el.matches(".message.assistant")) continue;
      const answer = Array.from(
        el.querySelectorAll<HTMLElement>(
          ".message-content > .rich-text:not([hidden]), .message-continuation > .rich-text:not([hidden])",
        ),
        body => body.innerText,
      ).join(" ").trim();
      if (!answer) continue;
      const excerpt = document.createElement("small");
      excerpt.textContent = compactText(answer, 110);
      preview.append(excerpt);
      break;
    }
    preview.hidden = false;
    const rect = tick.getBoundingClientRect();
    const top = rect.top + (rect.height - preview.offsetHeight) / 2;
    const y = Math.max(8, Math.min(top, window.innerHeight - preview.offsetHeight - 8));
    preview.style.top = Math.round(y - nav.getBoundingClientRect().top) + "px";
  }
  rail.addEventListener("scroll", hidePreview, { passive: true });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !preview.hidden) hidePreview();
  });
  nav.append(rail, preview);
  conversationEl.append(nav);

  const MIN_OUTLINE_TURNS = 4;
  const MIN_SCROLL_OVERFLOW_PX = 48;

  let entries: Array<{ el: HTMLElement; prompt: string }> = [];
  let activeIndex = -1;
  let scrollRaf = 0;
  let visibilityRaf = 0;
  let flashTimer = 0;
  let flashedEl: HTMLElement | null = null;

  const compactText = (raw: string, maxLen: number): string => {
    const clean = raw.replace(/\s+/g, " ").trim();
    return clean.length > maxLen ? clean.slice(0, maxLen - 1) + "…" : clean;
  };

  const extractPromptText = (el: HTMLElement): string => {
    const raw = el.dataset.rawText
      || el.querySelector(".rich-text")?.textContent
      || el.textContent
      || "";
    return compactText(raw, 88);
  };

  const setActive = (nextIndex: number) => {
    if (nextIndex === activeIndex) return;
    activeIndex = nextIndex;
    const ticks = rail.children;
    for (let i = 0; i < ticks.length; i += 1) {
      const isCurrent = i === activeIndex;
      ticks[i]?.classList.toggle("is-active", isCurrent);
      ticks[i]?.setAttribute("aria-current", isCurrent ? "true" : "false");
    }
    const activeTick = ticks[activeIndex] as HTMLElement | undefined;
    if (activeTick && typeof activeTick.scrollIntoView === "function") {
      activeTick.scrollIntoView({ block: "nearest" });
    }
  };

  const shouldShowOutline = (): boolean => {
    if (entries.length < MIN_OUTLINE_TURNS) return false;
    const clientHeight = scrollEl.clientHeight;
    if (clientHeight > 0 && scrollEl.scrollHeight <= clientHeight + MIN_SCROLL_OVERFLOW_PX) {
      return false;
    }
    return true;
  };

  const jumpTo = (index: number) => {
    hidePreview();
    const entry = entries[index];
    if (!entry || !entry.el.isConnected) return;
    entry.el.scrollIntoView({ behavior: "smooth", block: "start" });
    setActive(index);
    if (flashedEl) flashedEl.classList.remove("is-outline-target");
    if (flashTimer) window.clearTimeout(flashTimer);
    flashedEl = entry.el;
    entry.el.classList.add("is-outline-target");
    flashTimer = window.setTimeout(() => {
      entry.el.classList.remove("is-outline-target");
      if (flashedEl === entry.el) flashedEl = null;
    }, 950);
  };

  const syncActiveFromScroll = () => {
    scrollRaf = 0;
    if (entries.length < MIN_OUTLINE_TURNS || nav.hidden) return;
    const clientHeight = scrollEl.clientHeight;
    if (
      clientHeight > 0
      && scrollEl.scrollHeight > clientHeight + MIN_SCROLL_OVERFLOW_PX
      && scrollEl.scrollTop + clientHeight >= scrollEl.scrollHeight - 24
    ) {
      setActive(entries.length - 1);
      return;
    }
    const viewportTop = scrollEl.getBoundingClientRect().top + 132;
    let current = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const rect = entries[i].el.getBoundingClientRect();
      if (rect.top <= viewportTop) {
        current = i;
      } else {
        break;
      }
    }
    setActive(current);
  };

  const scheduleScrollSync = () => {
    if (scrollRaf) return;
    scrollRaf = window.requestAnimationFrame(syncActiveFromScroll);
  };

  const syncVisibility = () => {
    visibilityRaf = 0;
    if (!shouldShowOutline()) {
      hidePreview();
      nav.hidden = true;
      return;
    }
    const wasHidden = nav.hidden;
    nav.hidden = false;
    if (wasHidden || activeIndex < 0) syncActiveFromScroll();
  };

  const scheduleVisibilitySync = () => {
    if (visibilityRaf) return;
    if (typeof window.requestAnimationFrame === "function") {
      visibilityRaf = window.requestAnimationFrame(syncVisibility);
    } else {
      syncVisibility();
    }
  };

  const rebuild = () => {
    hidePreview();
    const userNodes = Array.from(messagesEl.querySelectorAll<HTMLElement>("article.message.user"));
    const nextEntries = userNodes
      .map((el) => ({ el, prompt: extractPromptText(el) }))
      .filter((entry) => Boolean(entry.prompt));
    entries = nextEntries;
    activeIndex = -1;
    if (entries.length < MIN_OUTLINE_TURNS) {
      nav.hidden = true;
      rail.replaceChildren();
      return;
    }
    const tickNodes: HTMLElement[] = [];
    entries.forEach((entry, index) => {
      const tick = document.createElement("button");
      tick.type = "button";
      tick.className = "message-outline-tick";
      tick.addEventListener("pointerenter", event => {
        if (event.pointerType === "mouse" && !event.buttons) showPreview(tick, entry);
      });
      tick.addEventListener("pointerleave", hover.leave);
      tick.addEventListener("focus", () => showPreview(tick, entry));
      tick.addEventListener("blur", hidePreview);
      tick.setAttribute("aria-label", entry.prompt);
      tick.addEventListener("click", () => jumpTo(index));
      tickNodes.push(tick);
    });
    rail.replaceChildren(...tickNodes);
    nav.classList.toggle("is-compact", entries.length >= 8 && entries.length < 16);
    nav.classList.toggle("is-dense", entries.length >= 16);
    syncVisibility();
  };

  const observer = new MutationObserver(() => rebuild());
  observer.observe(messagesEl, { childList: true });
  if (typeof ResizeObserver !== "undefined") {
    const resizeObserver = new ResizeObserver(() => scheduleVisibilitySync());
    resizeObserver.observe(scrollEl);
    resizeObserver.observe(messagesEl);
  }
  window.addEventListener("resize", scheduleVisibilitySync, { passive: true });
  scrollEl.addEventListener("scroll", scheduleScrollSync, { passive: true });
  rebuild();
}
