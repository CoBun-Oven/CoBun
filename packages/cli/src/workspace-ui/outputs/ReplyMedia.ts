import type { createMediaPreview } from "./MediaPreview.js";
import type { DeskControls } from "../WorkbenchDesk.js";
import type { OutputMessage } from "./OutputCatalog.js";

/** Read the visible ownership markers once per message revision, independent of receipt count. */
export function* outputMessages(messages: HTMLElement): Iterable<OutputMessage<HTMLElement>> {
  for (const row of messages.querySelectorAll<HTMLElement>(".message")) {
    if (row.classList.contains("user")) {
      yield { prompt: row.querySelector(".rich-text")?.textContent || "" };
      continue;
    }
    const target = row.querySelector<HTMLElement>(".message-content");
    if (!target || !row.classList.contains("assistant")) continue;
    const tools: string[] = [];
    for (const marker of row.querySelectorAll<HTMLElement>("[data-tool-id]")) {
      if (marker.dataset.toolId) tools.push(marker.dataset.toolId);
    }
    yield { target, tools, messageId: row.dataset.messageId };
  }
}

interface ReplyMediaControls extends Pick<DeskControls, "node" | "button" | "line"> {
  loadMedia: ReturnType<typeof createMediaPreview>;
  openDocument(path: string, previous: HTMLElement): void;
  browserLabel: string;
  citeOutput(path: string): void;
  citeLabel: string;
  citeTip: string;
  exportFile(path: string): void;
  exportLabel(path: string): string;
}

/** One observer for the whole conversation. Preserve players across updates, release hidden owners. */
export function bindReplyMedia(controls: ReplyMediaControls) {
  const {
    node,
    button,
    line,
    loadMedia,
    openDocument,
    browserLabel,
    citeOutput,
    citeLabel,
    citeTip,
    exportFile,
    exportLabel,
  } = controls;
  const cards = new Map<string, { figure: HTMLElement; cancel(): void; load(): void }>();
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !(target instanceof HTMLElement)) continue;
      const card = cards.get(target.dataset.mediaId || "");
      if (card?.figure !== target || !target.isConnected) continue;
      observer.unobserve(target);
      card.load();
    }
  }, { rootMargin: "400px" });

  function create(id: string, path: string, scope: string, content: HTMLElement) {
    const figure = node("figure", null, "reply-media");
    figure.dataset.mediaId = id;
    figure.dataset.scope = scope;
    figure.dataset.path = path;
    const view = node("div", null, "desk-document");
    const isVideo = /\.mp4$/i.test(path);
    const open = button(path, () => openDocument(path, open), isVideo ? "video" : "image");
    open.title = browserLabel + " · " + path;
    const cite = button(citeLabel, () => citeOutput(path), "steer", "reply-media-cite");
    cite.title = citeTip + " · " + path;
    const save = button(exportLabel(path), () => exportFile(path), "external");
    save.title = exportLabel(path);
    const actions = node("div", null, "reply-media-actions");
    actions.append(cite, save);
    const caption = line(open, actions);
    figure.append(view, caption);
    content.insertBefore(figure, content.querySelector(".message-actions"));
    let pending: AbortController | undefined;
    function cancel() {
      observer.unobserve(figure);
      pending?.abort();
      figure.querySelectorAll<HTMLMediaElement>("video,audio").forEach(player => player.pause());
      figure.remove();
    }
    async function load() {
      if (pending || !figure.isConnected) return;
      pending = new AbortController();
      try {
        await loadMedia({
          view,
          path,
          signal: pending.signal,
          anchor: open,
          reload: load,
          openImage: () => openDocument(path, open),
        });
      } finally {
        pending = undefined;
      }
    }
    cards.set(id, { figure, cancel, load });
    observer.observe(figure);
  }

  function clear() {
    observer.disconnect();
    for (const card of cards.values()) card.cancel();
    cards.clear();
  }

  function sync(media: ReadonlyMap<string, { path: string; target: HTMLElement }>, scope: string) {
    for (const [id, card] of cards) {
      const next = media.get(id);
      if (
        next && next.target === card.figure.parentElement && next.path === card.figure.dataset.path
        && card.figure.dataset.scope === scope
      ) continue;
      card.cancel();
      cards.delete(id);
    }
    for (const [id, { path, target }] of media) {
      if (!cards.has(id)) create(id, path, scope, target);
    }
  }
  return { sync, clear };
}
