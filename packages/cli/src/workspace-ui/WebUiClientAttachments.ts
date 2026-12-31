import type { WorkspaceApi } from "./WebUiClientTransport.js";
export interface BrowserAttachment {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  previewUrl: string;
  sourcePath?: string;
}

export interface OutputImageSource {
  path: string;
  read(): Promise<File>;
  current(): boolean;
}

interface AttachmentCopy {
  removeAttachment: string;
  attachmentLimit: string;
  attachmentAdded: string;
  attachmentRemoved: string;
}

interface AttachmentElements {
  attachmentList: HTMLElement;
  attachmentShelf: HTMLElement;
  attachmentCount: HTMLElement;
  attachmentButton: HTMLButtonElement;
  attachmentInput: HTMLInputElement;
}

interface AttachmentState {
  ready: boolean;
  attachments: BrowserAttachment[];
  sessionChanging: boolean;
  projectLaunchPending: boolean;
}

interface AttachmentRuntime {
  copy: AttachmentCopy;
  elements: AttachmentElements;
  state: AttachmentState;
  api: WorkspaceApi;
  showToast: (message: string, tone?: string) => void;
  updateSendButtonState: () => void;
}

/** Typed browser factory for image attachment lifecycle management. */
function createAttachmentController(runtime: AttachmentRuntime) {
  const { copy, elements, state, api, showToast, updateSendButtonState } = runtime;

  const inactive = new Map<string, BrowserAttachment[]>();
  const uploads = new WeakMap<BrowserAttachment[], number>();
  const pendingPaths = new WeakMap<BrowserAttachment[], Set<string>>();
  const scopes = new WeakMap<BrowserAttachment[], string>();
  const discarded = new WeakSet<BrowserAttachment[]>();

  function restoreReferences(scope: string): BrowserAttachment[] {
    try {
      const data: unknown = JSON.parse(sessionStorage.getItem(scope + ".uploads") || "[]");
      if (!Array.isArray(data) || data.length > 4) return [];
      return data.flatMap(item =>
        item && typeof item.id === "string" && /^att_[0-9a-f]{32}$/.test(item.id)
          && typeof item.name === "string" && item.name.length <= 255
          && ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(item.mediaType)
          && Number.isSafeInteger(item.size) && item.size > 0 && item.size <= 5 * 1024 * 1024
          ? [{
            id: item.id,
            name: item.name,
            size: item.size,
            mediaType: item.mediaType,
            previewUrl: "",
            sourcePath: typeof item.sourcePath === "string" ? item.sourcePath : undefined,
          }]
          : []
      );
    } catch {
      return [];
    }
  }

  function persistReferences(group: BrowserAttachment[]) {
    const scope = scopes.get(group);
    if (!scope) return;
    try {
      const key = scope + ".uploads";
      if (!group.length) sessionStorage.removeItem(key);
      else
        sessionStorage.setItem(
          key,
          JSON.stringify(
            group.map(({ id, name, size, mediaType, sourcePath }) => ({
              id,
              name,
              size,
              mediaType,
              sourcePath,
            })),
          ),
        );
    } catch { /* The active document still owns the upload handles. */ }
  }

  function switchAttachmentDraft(
    previous: string | null,
    next: string,
    published = false,
    saved?: Omit<BrowserAttachment, "previewUrl">[],
  ): void {
    if (previous && published) {
      try {
        sessionStorage.removeItem(previous + ".uploads");
      } catch { /* Keep the live handles when storage is disabled. */ }
      scopes.set(state.attachments, next);
      persistReferences(state.attachments);
      return;
    }
    if (previous && (state.attachments.length || uploads.get(state.attachments))) {
      inactive.set(previous, state.attachments);
    }
    state.attachments = inactive.get(next)
      ?? (previous === null && (state.attachments.length || uploads.get(state.attachments))
        ? state.attachments
        : restoreReferences(next));
    if (saved) {
      const current = state.attachments;
      state.attachments = saved.map(file =>
        current.find(item => item.id === file.id)
          ?? { ...file, previewUrl: "" }
      );
      for (const item of current)
        if (!state.attachments.includes(item)) URL.revokeObjectURL(item.previewUrl);
    }
    scopes.set(state.attachments, next);
    inactive.delete(next);
    renderAttachments();
  }

  function releaseUpload(id: string): void {
    void api("removeAttachment", { query: { id } }).catch(() => {});
  }

  function discardAttachmentDraft(key: string): void {
    const group = inactive.get(key)
      ?? (scopes.get(state.attachments) === key ? state.attachments : restoreReferences(key));
    try {
      sessionStorage.removeItem(key + ".uploads");
    } catch { /* Storage may be disabled. */ }
    inactive.delete(key);
    discarded.add(group);
    for (const attachment of group) {
      URL.revokeObjectURL(attachment.previewUrl);
      releaseUpload(attachment.id);
    }
    group.length = 0;
  }

  function syncAttachmentButton(): void {
    elements.attachmentButton.disabled = !state.ready || state.sessionChanging
      || state.projectLaunchPending
      || state.attachments.length >= 4 || Boolean(uploads.get(state.attachments));
  }

  function renderAttachments(): void {
    elements.attachmentList.replaceChildren();
    elements.attachmentShelf.hidden = state.attachments.length === 0;
    elements.attachmentCount.textContent = String(state.attachments.length);
    elements.attachmentCount.hidden = state.attachments.length === 0;
    elements.attachmentCount.setAttribute(
      "aria-label",
      String(state.attachments.length),
    );
    for (const attachment of state.attachments) {
      const card = document.createElement("div");
      card.className = "attachment-card";
      const image = document.createElement("img");
      if (attachment.previewUrl) image.src = attachment.previewUrl;
      image.alt = "";
      const copyBlock = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = attachment.name;
      if (attachment.sourcePath) name.title = attachment.sourcePath;
      const size = document.createElement("small");
      size.textContent = `${Math.max(1, Math.round(attachment.size / 1024))} KB`;
      copyBlock.append(name, size);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.attachmentRemove = attachment.id;
      remove.textContent = "×";
      remove.setAttribute("aria-label", copy.removeAttachment);
      if (attachment.previewUrl) card.append(image);
      card.append(copyBlock, remove);
      elements.attachmentList.append(card);
    }
    updateSendButtonState();
  }

  async function attachOutputImage(source: OutputImageSource): Promise<void> {
    if (!state.ready || state.projectLaunchPending || state.sessionChanging) return;
    const group = state.attachments;
    const paths = pendingPaths.get(group) ?? new Set<string>();
    if (paths.has(source.path) || group.some(item => item.sourcePath === source.path)) return;
    pendingPaths.set(group, paths);
    paths.add(source.path);
    try {
      await uploadAttachment(source, group);
    } finally {
      paths.delete(source.path);
    }
  }

  async function uploadAttachment(
    input: File | OutputImageSource,
    group = state.attachments,
  ): Promise<void> {
    if (discarded.has(group)) return;
    if (group.length + (uploads.get(group) ?? 0) >= 4) {
      showToast(copy.attachmentLimit, "warning");
      return;
    }
    const source = "read" in input ? input : undefined;
    const stale = () =>
      discarded.has(group)
      || (source && (group !== state.attachments || !source.current()));
    // Reserve the slot and block submit before reading the output, including streamed images.
    uploads.set(group, (uploads.get(group) ?? 0) + 1);
    updateSendButtonState();
    try {
      const file = "read" in input ? await input.read() : input;
      if (stale()) return;
      if (
        !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)
        || file.size <= 0 || file.size > 5 * 1024 * 1024
      ) {
        showToast(copy.attachmentLimit, "warning");
        return;
      }
      const result = (await api("uploadAttachment", {
        query: { name: file.name || "image" },
        upload: file,
      })) as { attachment?: Partial<BrowserAttachment> };
      const attachment = result.attachment || {};
      if (stale()) {
        if (attachment.id) releaseUpload(attachment.id);
        return;
      }
      group.push({
        id: String(attachment.id || ""),
        name: attachment.name || file.name || "image",
        mediaType: attachment.mediaType || file.type,
        size: Number(attachment.size || file.size),
        previewUrl: URL.createObjectURL(file),
        sourcePath: source?.path,
      });
      persistReferences(group);
      if (group === state.attachments) {
        renderAttachments();
      }
    } catch (error: unknown) {
      if (stale()) return;
      showToast(
        error instanceof Error ? error.message : String(error),
        "error",
      );
    } finally {
      uploads.set(group, (uploads.get(group) ?? 1) - 1);
      updateSendButtonState();
      elements.attachmentInput.value = "";
    }
  }

  async function addAttachmentFiles(
    files: Iterable<File> | ArrayLike<File> | null | undefined,
  ): Promise<void> {
    if (!state.ready || state.projectLaunchPending || state.sessionChanging) return;
    const group = state.attachments;
    for (
      const file of Array.from(files || []).slice(
        0,
        4 - group.length,
      )
    ) {
      await uploadAttachment(file, group);
    }
  }

  async function removeAttachment(id: string): Promise<void> {
    const group = state.attachments;
    const index = group.findIndex(
      (attachment) => attachment.id === id,
    );
    if (index === -1) return;
    const attachment = group[index];
    const removeButton = elements.attachmentList.querySelector<HTMLButtonElement>(
      `[data-attachment-remove="${CSS.escape(id)}"]`,
    );
    if (removeButton) removeButton.disabled = true;
    try {
      await api("removeAttachment", { query: { id } });
      const currentIndex = group.findIndex(
        (item) => item.id === id,
      );
      if (currentIndex !== -1) group.splice(currentIndex, 1);
      if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
      persistReferences(group);
      renderAttachments();
    } catch (error: unknown) {
      if (removeButton) removeButton.disabled = false;
      showToast(
        error instanceof Error ? error.message : String(error),
        "error",
      );
    }
  }

  function consumeAttachments(ids: string[] | null | undefined, group = state.attachments): void {
    const consumed = new Set(ids || []);
    for (const attachment of group.slice()) {
      if (!consumed.has(attachment.id)) continue;
      URL.revokeObjectURL(attachment.previewUrl);
      group.splice(group.indexOf(attachment), 1);
    }
    persistReferences(group);
    renderAttachments();
  }

  return {
    uploadingImages: () => Boolean(uploads.get(state.attachments)),
    // Navigation only disposes the active group. Other workspaces own their uploads.
    hasAttachmentDrafts: () =>
      state.attachments.length > 0 || Boolean(uploads.get(state.attachments)),
    syncAttachmentButton,
    switchAttachmentDraft,
    discardAttachmentDraft,
    renderAttachments,
    attachOutputImage,
    addAttachmentFiles,
    removeAttachment,
    consumeAttachments,
  };
}

/** Image upload, paste, drag-and-drop, preview, and removal behavior. */
export const WEB_UI_CLIENT_ATTACHMENTS_SCRIPT =
  `  const { uploadingImages, hasAttachmentDrafts, syncAttachmentButton, switchAttachmentDraft, discardAttachmentDraft, renderAttachments, attachOutputImage, addAttachmentFiles, removeAttachment, consumeAttachments } = `
  + `(${createAttachmentController.toString()})({ copy, elements, state, api, showToast, updateSendButtonState });\n\n`;
