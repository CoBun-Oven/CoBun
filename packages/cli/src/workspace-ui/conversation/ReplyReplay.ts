import type { WorkspaceApi } from "../WebUiClientTransport.js";

interface Row {
  id: string;
  position?: number;
  role?: string;
  text?: string;
  turnId?: string;
}
interface Replay {
  position: number;
  reply: string;
  question: string;
}
/** Resolve adjacent rows by transcript position, even when they are on different pages. */
export function createReplyReplay(host: {
  api: WorkspaceApi;
  state: {
    busy: boolean;
    messageSessionId: string;
    messageCache: Map<string, Row>;
    status?: { workspaceScope?: string };
  };
  blocked: (text: string) => boolean;
  send: (text: string, source: Replay) => Promise<string | undefined>;
  invalid: () => void;
}) {
  const { state } = host;
  let pending = false;
  const versions = new Map<string, string[]>();
  // Only opaque identifiers survive reload. Limit both storage and traversal costs.
  const keyName = "cobun.reply-links.1";
  const links: string[][] = [];
  function link(owner: string, source: string, target: string) {
    const prefix = owner + "\n";
    const group = versions.get(prefix + source) ?? [source];
    if (group.includes(target)) return;
    group.push(target);
    versions.set(prefix + source, group);
    versions.set(prefix + target, group);
  }
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(keyName) || "[]");
    if (Array.isArray(saved)) {
      for (const item of saved.slice(-128)) {
        if (
          !Array.isArray(item) || item.length !== 3
          || !item.every(x => typeof x === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(x))
        ) continue;
        links.push(item);
        link(item[0], item[1], item[2]);
      }
    }
  } catch { /* Private browsing may disable storage. */ }
  async function retry(message: Row) {
    if (state.busy || pending) return;
    const position = message.position,
      session = state.messageSessionId,
      scope = state.status?.workspaceScope;
    if (!position || !session) return host.invalid();
    pending = true;
    try {
      const current = () =>
        session === state.messageSessionId && scope === state.status?.workspaceScope && !state.busy;
      let user = Array.from(state.messageCache.values()).find(item =>
        item.position === position - 1
      );
      if (!user) {
        const data = await host.api("messages", {
          query: { before: String(position), limit: "20" },
        }) as { page?: { sessionId: string }; messages?: Row[] };
        if (!current()) return;
        if (data.page?.sessionId === session) user = data.messages?.at(-1);
      }
      if (
        user?.position !== position - 1 || user.role !== "user" || !user.text?.trim()
        || host.blocked(user.text.trim())
        || (user.turnId && message.turnId && user.turnId !== message.turnId)
      ) return host.invalid();
      const next = await host.send(user.text, { reply: message.id, question: user.id, position });
      if (!next || session !== state.messageSessionId) return;
      links.push([session, message.turnId || message.id, next]);
      if (links.length > 128) links.shift();
      versions.clear();
      for (const [owner, source, target] of links) link(owner, source, target);
      try {
        sessionStorage.setItem(keyName, JSON.stringify(links));
      } catch { /* In-memory only. */ }
    } catch {
      host.invalid();
    } finally {
      pending = false;
    }
  }
  function render(rows: Map<string, { message: Row; node: HTMLElement }>, labels: string[]) {
    if (!versions.size) return;
    const mounted = new Map<string, HTMLElement>();
    for (const { message, node } of rows.values()) {
      const id = message.turnId || message.id;
      if (message.role !== "assistant" || !versions.has(state.messageSessionId + "\n" + id))
        continue;
      node.querySelector(".reply-versions")?.remove();
      mounted.set(id, node);
    }
    for (const [id, node] of mounted) {
      const group = versions.get(state.messageSessionId + "\n" + id)?.filter(key =>
        mounted.has(key)
      );
      if (!group || group.length < 2) continue;
      const i = group.indexOf(id);
      const box = document.createElement("span");
      box.className = "reply-versions";
      for (const step of [-1, 1]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "message-action";
        button.innerHTML = step < 0
          ? '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.75 5.75 8 10 12.25"/></svg>'
          : '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.75 10.25 8 6 12.25"/></svg>';
        button.setAttribute("aria-label", labels[step < 0 ? 0 : 1]);
        const dest = mounted.get(group[i + step]);
        button.disabled = !dest;
        button.onclick = () => {
          dest?.scrollIntoView({ block: "center" });
          dest?.querySelector<HTMLButtonElement>(".reply-versions button:not(:disabled)")?.focus({
            preventScroll: true,
          });
        };
        if (step > 0) {
          const count = document.createElement("span");
          count.className = "reply-version-count";
          count.textContent = (i + 1) + " / " + group.length;
          box.append(count);
        }
        box.append(button);
      }
      node.querySelector(".message-actions")?.prepend(box);
    }
  }
  return { retry, render };
}
