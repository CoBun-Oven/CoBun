import type { createWorkspacePreview } from "../browser-preview/WorkspaceDocument.js";
import type { DeskControls } from "../WorkbenchDesk.js";
import type { createPreviewRequests } from "./PreviewRequests.js";

interface MediaControls extends Pick<DeskControls, "button" | "hint" | "line" | "t"> {
  preview: ReturnType<typeof createPreviewRequests>["read"];
  drawDocument: ReturnType<typeof createWorkspacePreview>;
  prepareMedia(view: HTMLElement, path?: string): void;
}

interface MediaView {
  view: HTMLElement;
  path: string;
  signal: AbortSignal;
  anchor: HTMLElement;
  reload(): void;
  openImage?(): void;
}

/** Use the same decode and retry lifecycle in replies and the output board. */
export function createMediaPreview(
  { preview, drawDocument, prepareMedia, button, line, hint, t }: MediaControls,
) {
  const failed = new WeakMap<HTMLButtonElement, MediaView>();

  function unavailable(target: MediaView) {
    const { view, path, anchor } = target;
    const focused = view.contains(document.activeElement);
    const label = t("Reload preview", "重新加载预览", "重新載入預覽");
    const retry = button(
      label,
      () => {
        if (document.activeElement === retry) anchor.focus({ preventScroll: true });
        // Retry only mounted failures. Successful players keep their playback position.
        for (const trigger of document.querySelectorAll<HTMLButtonElement>(".preview-retry")) {
          const other = failed.get(trigger);
          if (other?.path !== path || trigger.disabled) continue;
          trigger.disabled = true;
          other.reload();
        }
      },
      "reload",
      "preview-retry",
    );
    retry.setAttribute("aria-label", label);
    failed.set(retry, target);
    const failure = line(hint(t("Media unavailable", "媒体不可用", "媒體無法使用")), retry);
    failure.classList.add("preview-error");
    view.replaceChildren(failure);
    if (focused) retry.focus({ preventScroll: true });
  }

  return async function loadMedia(target: MediaView) {
    const { view, path, signal, openImage } = target;
    const current = () => !signal.aborted && view.isConnected;
    view.setAttribute("aria-busy", "true");
    try {
      const result = await preview(path, signal);
      if (!current()) return;
      const video = /\.(mp4|mov|webm)$/i.test(path);
      if (
        result.unavailable || !result.mime || !(result.streamUrl || result.base64)
        || !(video
          ? result.mime.startsWith("video/")
          : /^image\/(png|jpeg|webp|gif)$/.test(result.mime))
      ) return unavailable(target);
      drawDocument(view, path, result);
      prepareMedia(view, openImage ? undefined : path);
      const media = view.querySelector("img,video");
      if (!(media instanceof HTMLImageElement || media instanceof HTMLVideoElement)) {
        return unavailable(target);
      }
      if (media instanceof HTMLImageElement && openImage) media.onclick = openImage;
      // A valid preview can still fail when WebKit decodes or streams it.
      media.onerror = () => {
        if (current() && view.contains(media)) unavailable(target);
      };
    } catch {
      if (current()) unavailable(target);
    } finally {
      view.removeAttribute("aria-busy");
    }
  };
}
