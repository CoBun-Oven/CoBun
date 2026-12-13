/** Minimal left-gutter vertical segment rail for jump-to-prompt navigation. */

export function bindMessageOutline(): void {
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
  rail.setAttribute("role", "list");

  nav.append(rail);
  conversationEl.append(nav);

  let entries: Array<{ el: HTMLElement; prompt: string }> = [];
  let activeIndex = -1;
  let scrollRaf = 0;
  let flashTimer: number | undefined;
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
    if (activeTick) activeTick.scrollIntoView({ block: "nearest" });
  };

  const jumpTo = (index: number) => {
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
    if (entries.length < 2) return;
    const viewportTop = scrollEl.getBoundingClientRect().top + 88;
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

  const rebuild = () => {
    const userNodes = Array.from(messagesEl.querySelectorAll<HTMLElement>("article.message.user"));
    const nextEntries = userNodes
      .map((el) => ({ el, prompt: extractPromptText(el) }))
      .filter((entry) => Boolean(entry.prompt));
    entries = nextEntries;
    activeIndex = -1;
    if (entries.length < 2) {
      nav.hidden = true;
      rail.replaceChildren();
      return;
    }
    const tickNodes: HTMLElement[] = [];
    entries.forEach((entry, index) => {
      const tick = document.createElement("button");
      tick.type = "button";
      tick.className = "message-outline-tick";
      tick.setAttribute("role", "listitem");
      tick.setAttribute("aria-label", entry.prompt);
      tick.addEventListener("click", () => jumpTo(index));
      tickNodes.push(tick);
    });
    rail.replaceChildren(...tickNodes);
    nav.classList.toggle("is-compact", entries.length >= 8 && entries.length < 16);
    nav.classList.toggle("is-dense", entries.length >= 16);
    nav.hidden = false;
    syncActiveFromScroll();
  };

  const observer = new MutationObserver(() => rebuild());
  observer.observe(messagesEl, { childList: true });
  scrollEl.addEventListener("scroll", scheduleScrollSync, { passive: true });
  rebuild();
}
