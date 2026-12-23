interface DialogHost {
  state: {
    status?: { workspaceScope?: string; permissions?: { mode: string; fullAccess: boolean } };
  };
  elements: {
    fullAccessDialog: HTMLElement;
    fullAccessBackdrop: HTMLButtonElement;
    fullAccessCancel: HTMLButtonElement;
    fullAccessConfirm: HTMLButtonElement;
    permissionSelect: HTMLSelectElement;
  };
  applySettings: (patch: Record<string, unknown>) => Promise<void>;
  loadStatus: () => Promise<void>;
  syncSelectControl: (select: HTMLSelectElement) => void;
  syncApplicationModalState: () => void;
}

/** A confirmation belongs to its original conversation, including while a save is pending. */
export function bindPermissionDialog(host: DialogHost) {
  const { elements, state, syncApplicationModalState, syncSelectControl, applySettings } = host;
  const {
    fullAccessDialog: dialog,
    fullAccessCancel: cancel,
    fullAccessBackdrop: backdrop,
    fullAccessConfirm: confirmButton,
    permissionSelect,
  } = elements;
  const more = dialog.querySelector<HTMLDetailsElement>("#fullAccessMore")!;
  const first = more.querySelector("summary")!;
  let pending: {
    scope?: string;
    returnTo: Element | null;
    promise: Promise<boolean>;
    resolve: (approved: boolean) => void;
    submitting: boolean;
  } | undefined;

  function setSubmitting(busy: boolean) {
    if (busy) dialog.setAttribute("aria-busy", "true");
    else dialog.removeAttribute("aria-busy");
    backdrop.disabled = cancel.disabled = confirmButton.disabled = busy;
  }
  function finish(approved: boolean, stale = false) {
    if (!pending) return;
    const { returnTo, resolve } = pending;
    pending = undefined;
    dialog.hidden = true;
    dialog.setAttribute("aria-hidden", "true");
    setSubmitting(false);
    syncApplicationModalState();
    if (!stale && returnTo instanceof HTMLElement && returnTo.isConnected)
      returnTo.focus({ preventScroll: true });
    resolve(approved);
    if (!approved && !stale) void host.loadStatus().catch(() => {});
  }
  function syncPermissionScope() {
    if (pending && pending.scope !== state.status?.workspaceScope) finish(false, true);
  }
  function closeFullAccessDialog() {
    if (!pending?.submitting) finish(false);
  }
  function requestPermissionMode(mode: string) {
    if (mode !== "auto") return applySettings({ permissionMode: mode });
    if (state.status?.permissions?.fullAccess) return Promise.resolve(true);
    if (pending) return pending.promise;
    let resolve!: (approved: boolean) => void;
    const promise = new Promise<boolean>(done => {
      resolve = done;
    });
    pending = {
      scope: state.status?.workspaceScope,
      returnTo: document.activeElement,
      promise,
      resolve,
      submitting: false,
    };
    permissionSelect.value = state.status?.permissions?.mode || "normal";
    syncSelectControl(permissionSelect);
    more.open = false;
    more.parentElement!.scrollTop = 0;
    dialog.hidden = false;
    dialog.setAttribute("aria-hidden", "false");
    syncApplicationModalState();
    confirmButton.focus();
    return promise;
  }

  backdrop.addEventListener("click", closeFullAccessDialog);
  cancel.addEventListener("click", closeFullAccessDialog);
  confirmButton.addEventListener("click", async () => {
    syncPermissionScope();
    const request = pending;
    if (!request || request.submitting) return;
    request.submitting = true;
    setSubmitting(true);
    try {
      await applySettings({ permissionMode: "auto", fullAccessConfirmed: true });
      if (pending === request) finish(true);
    } catch {
      if (pending === request) finish(false);
    }
  });
  dialog.addEventListener("keydown", event => {
    // Holding Enter on the mode selector must not confirm the newly opened dialog.
    if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
    if (event.key !== "Tab") return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      confirmButton.focus();
    } else if (!event.shiftKey && document.activeElement === confirmButton) {
      event.preventDefault();
      first.focus();
    }
  });
  return { closeFullAccessDialog, requestPermissionMode, syncPermissionScope };
}
