import type {
  ProviderAuthAction,
  ProviderAuthPreset,
  ProviderAuthResult,
  WebUiProviderProfileSummary,
} from "../workspace-protocol/ProviderAuth.js";

/** Manage in-app Settings -> Models & Reasoning -> API Keys without exposing plaintext secrets. */
export function createProviderAuthController(deps: {
  request: (payload: ProviderAuthAction) => Promise<ProviderAuthResult>;
  presets: readonly ProviderAuthPreset[];
  reload: () => Promise<unknown>;
  toast: (message: string, kind?: string) => void;
}) {
  const section = document.getElementById("providerAuthSection");
  const list = document.getElementById("providerAuthList");
  const addBtn = document.getElementById("providerAuthAddBtn") as HTMLButtonElement | null;
  const form = document.getElementById("providerAuthForm") as HTMLFormElement | null;
  const presetSelect = document.getElementById("providerAuthPreset") as HTMLSelectElement | null;
  const nameField = document.getElementById("providerAuthNameField");
  const nameInput = document.getElementById("providerAuthName") as HTMLInputElement | null;
  const baseUrlInput = document.getElementById("providerAuthBaseUrl") as HTMLInputElement | null;
  const keyField = document.getElementById("providerAuthKeyField");
  const keyInput = document.getElementById("providerAuthKey") as HTMLInputElement | null;
  const keyToggle = document.getElementById("providerAuthKeyToggle") as HTMLButtonElement | null;
  const activateInput = document.getElementById("providerAuthActivate") as HTMLInputElement | null;
  const cancelBtn = document.getElementById("providerAuthCancel") as HTMLButtonElement | null;
  const saveBtn = document.getElementById("providerAuthSave") as HTMLButtonElement | null;
  const feedback = document.getElementById("providerAuthFeedback");

  const defaults = new Map(Array.from(presetSelect?.options ?? [], option =>
    [
      option.value,
      {
        url: option.dataset.baseUrl ?? "",
        needsKey: option.dataset.needsKey === "true",
        custom: option.dataset.custom === "true",
      },
    ] as const));

  const editSvg =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 19.25h7" stroke-opacity="0.46"/><path d="M16.25 4.25a1.85 1.85 0 0 1 2.62 2.62L8.4 17.35l-3.65.9.9-3.65L16.25 4.25Z"/></svg>';
  const deleteSvg =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6.5h14M9.5 6.5V5.25A1.25 1.25 0 0 1 10.75 4h2.5A1.25 1.25 0 0 1 14.5 5.25V6.5M7 6.5l.7 11.2a1.8 1.8 0 0 0 1.8 1.7h5a1.8 1.8 0 0 0 1.8-1.7l.7-11.2"/><path d="M10.25 10.25v5.25M13.75 10.25v5.25" stroke-opacity="0.48"/></svg>';

  const text = (key: string, fallback: string) => section?.dataset?.[key] || fallback;
  let profiles: WebUiProviderProfileSummary[] = [];
  let editingId = "";
  let busy = false;
  let armedBtn: HTMLButtonElement | null = null;
  let armedTimer: ReturnType<typeof setTimeout> | undefined;

  const setFeedback = (message?: string) => {
    if (!feedback) return;
    feedback.textContent = message || "";
    feedback.hidden = !message;
  };

  const disarmDelete = () => {
    if (armedTimer) clearTimeout(armedTimer);
    armedTimer = undefined;
    if (armedBtn) {
      armedBtn.classList.remove("is-confirming");
      delete armedBtn.dataset.confirmDelete;
      if (armedBtn.dataset.baseAriaLabel) {
        armedBtn.setAttribute("aria-label", armedBtn.dataset.baseAriaLabel);
      }
      armedBtn = null;
    }
  };

  const syncPresetFields = (prefillUrl = true, hasExistingKey = false) => {
    const preset = presetSelect?.value || "deepseek";
    const spec = defaults.get(preset);
    if (!spec) return;
    if (nameField) nameField.hidden = !spec.custom;
    if (keyField) keyField.hidden = !spec.needsKey;
    if (prefillUrl && baseUrlInput) baseUrlInput.value = spec.url;
    if (keyInput) {
      keyInput.placeholder = hasExistingKey
        ? text("keyKeep", "Leave blank to keep saved key")
        : text("keyPlaceholder", "Paste API key");
    }
  };

  const closeForm = () => {
    if (!form) return;
    form.hidden = true;
    editingId = "";
    if (keyInput) {
      keyInput.value = "";
      keyInput.type = "password";
    }
    keyToggle?.setAttribute("aria-pressed", "false");
    setFeedback();
  };

  const openForm = (existing?: WebUiProviderProfileSummary) => {
    if (!form || !presetSelect || !baseUrlInput || !nameInput || !keyInput || !activateInput)
      return;
    disarmDelete();
    setFeedback();
    if (existing) {
      editingId = existing.id;
      const preset = defaults.has(existing.id)
        ? existing.id
        : existing.type === "anthropic-compatible"
        ? "custom-anthropic"
        : "custom-openai";
      presetSelect.value = preset;
      presetSelect.disabled = true;
      nameInput.value = existing.name;
      baseUrlInput.value = existing.baseUrl || defaults.get(preset)?.url || "";
      keyInput.value = "";
      activateInput.checked = existing.active || !profiles.some((p) => p.active);
      syncPresetFields(false, existing.hasKey);
    } else {
      editingId = "";
      presetSelect.disabled = false;
      presetSelect.value = "deepseek";
      nameInput.value = "";
      keyInput.value = "";
      activateInput.checked = true;
      syncPresetFields(true, false);
    }
    form.hidden = false;
    (defaults.get(presetSelect.value)?.custom
      ? nameInput
      : defaults.get(presetSelect.value)?.needsKey
      ? keyInput
      : baseUrlInput)?.focus();
  };

  const setBusy = (next: boolean) => {
    busy = next;
    if (addBtn) addBtn.disabled = next;
    if (saveBtn) {
      saveBtn.disabled = next;
      saveBtn.textContent = next ? text("saving", "Saving…") : text("save", "Save");
    }
    if (cancelBtn) cancelBtn.disabled = next;
    for (const button of list?.querySelectorAll("button") ?? []) button.disabled = next;
  };

  const formatHost = (url: string) => {
    try {
      return new URL(url).host;
    } catch {
      return "";
    }
  };

  const render = (items: WebUiProviderProfileSummary[]) => {
    profiles = Array.isArray(items) ? items : [];
    if (!list) return;
    disarmDelete();
    if (profiles.length === 0) {
      const empty = document.createElement("p");
      empty.className = "provider-auth-empty";
      empty.textContent = text("empty", "No API keys added yet.");
      list.replaceChildren(empty);
      return;
    }
    const rows = profiles.map((item) => {
      const row = document.createElement("div");
      row.className = "provider-auth-row" + (item.active ? " is-active" : "");
      const lead = document.createElement("span");
      lead.className = "provider-auth-lead";
      const title = document.createElement("strong");
      title.textContent = item.name;
      lead.append(title);

      const badge = document.createElement("span");
      badge.className = "provider-auth-badge"
        + (item.active && item.hasKey ? " is-active" : item.hasKey ? " is-ready" : "");
      badge.textContent = item.active && item.hasKey
        ? text("active", "Active")
        : item.keySource === "keychain"
        ? text("saved", "Key saved")
        : item.keySource === "env"
        ? text("env", "Env")
        : item.keySource === "local"
        ? text("local", "Local")
        : text("missing", "No key");
      lead.append(badge);

      const host = formatHost(item.baseUrl);
      if (host) {
        const meta = document.createElement("span");
        meta.className = "provider-auth-host";
        meta.textContent = host;
        lead.append(meta);
      }

      const actions = document.createElement("span");
      actions.className = "provider-auth-actions";
      if (!item.hasKey && !item.savedProfile) {
        const connectBtn = document.createElement("button");
        connectBtn.type = "button";
        connectBtn.className = "provider-auth-use";
        connectBtn.dataset.providerAction = "edit";
        connectBtn.dataset.providerId = item.id;
        connectBtn.textContent = text("connect", "Connect");
        actions.append(connectBtn);
      } else {
        if (!item.active && item.hasKey) {
          const useBtn = document.createElement("button");
          useBtn.type = "button";
          useBtn.className = "provider-auth-use";
          useBtn.dataset.providerAction = "activate";
          useBtn.dataset.providerId = item.id;
          useBtn.textContent = text("use", "Use");
          actions.append(useBtn);
        }
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "provider-auth-icon-btn";
        editBtn.dataset.providerAction = "edit";
        editBtn.dataset.providerId = item.id;
        editBtn.setAttribute("aria-label", text("edit", "Edit") + " · " + item.name);
        editBtn.innerHTML = editSvg;
        actions.append(editBtn);

        if (item.savedProfile || item.keySource === "keychain") {
          const deleteBtn = document.createElement("button");
          deleteBtn.type = "button";
          deleteBtn.className = "provider-auth-icon-btn is-delete";
          deleteBtn.dataset.providerAction = "delete";
          deleteBtn.dataset.providerId = item.id;
          deleteBtn.setAttribute("aria-label", text("delete", "Delete") + " · " + item.name);
          deleteBtn.innerHTML = deleteSvg;
          actions.append(deleteBtn);
        }
      }

      row.append(lead, actions);
      return row;
    });
    list.replaceChildren(...rows);
  };

  addBtn?.addEventListener("click", () => {
    if (form && !form.hidden && !editingId) closeForm();
    else openForm();
  });
  cancelBtn?.addEventListener("click", closeForm);
  presetSelect?.addEventListener("change", () => syncPresetFields(true, false));
  keyToggle?.addEventListener("click", () => {
    if (!keyInput) return;
    const showing = keyInput.type === "text";
    keyInput.type = showing ? "password" : "text";
    keyToggle.setAttribute("aria-pressed", String(!showing));
  });

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !presetSelect || !baseUrlInput) return;
    const preset = deps.presets.find(id => id === presetSelect.value);
    if (!preset) return;
    const baseUrl = baseUrlInput.value.trim();
    const apiKey = keyInput?.value.trim() || "";
    const name = nameInput?.value.trim() || "";
    if (!baseUrl) {
      setFeedback(text("invalidUrl", "Enter a valid API URL."));
      baseUrlInput.focus();
      return;
    }
    const existing = editingId ? profiles.find((item) => item.id === editingId) : undefined;
    if (defaults.get(preset)?.needsKey && !apiKey && !existing?.hasKey) {
      setFeedback(text("missingKey", "Enter an API key."));
      keyInput?.focus();
      return;
    }
    setFeedback();
    setBusy(true);
    try {
      const result = await deps.request({
        action: "save",
        preset,
        ...(editingId ? { providerId: editingId } : {}),
        ...(name ? { name } : {}),
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        activate: activateInput ? activateInput.checked : true,
      });
      if (!result?.ok) {
        setFeedback(result?.message || text("saveError", "Could not save provider."));
        return;
      }
      closeForm();
      await deps.reload();
      const discovered = Number(result.discoveredModels || 0);
      deps.toast(
        text("savedToast", "API key saved")
          + (discovered > 0 ? " · " + discovered + " " + text("modelsUnit", "models") : ""),
        "success",
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  });

  list?.addEventListener("click", async (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>(
      "[data-provider-action]",
    );
    if (!button || busy) return;
    const action = button.dataset.providerAction;
    const providerId = button.dataset.providerId || "";
    if (!providerId) return;
    if (action === "edit") {
      const target = profiles.find((item) => item.id === providerId);
      if (target) openForm(target);
      return;
    }
    if (action === "delete") {
      if (button.dataset.confirmDelete !== "true") {
        disarmDelete();
        armedBtn = button;
        button.dataset.baseAriaLabel = button.getAttribute("aria-label") || "";
        button.dataset.confirmDelete = "true";
        button.classList.add("is-confirming");
        button.setAttribute("aria-label", text("confirmDelete", "Confirm delete"));
        armedTimer = setTimeout(disarmDelete, 3500);
        return;
      }
      disarmDelete();
      setBusy(true);
      try {
        const result = await deps.request({ action: "delete", providerId });
        if (!result?.ok) {
          deps.toast(result?.message || "Could not delete credential.", "error");
          return;
        }
        if (editingId === providerId) closeForm();
        await deps.reload();
        deps.toast(text("deletedToast", "Credential removed"), "success");
      } catch (error) {
        deps.toast(error instanceof Error ? error.message : String(error), "error");
      } finally {
        setBusy(false);
      }
      return;
    }
    if (action === "activate") {
      disarmDelete();
      setBusy(true);
      try {
        const result = await deps.request({ action: "activate", providerId });
        if (!result?.ok) {
          deps.toast(result?.message || "Could not switch provider.", "error");
          return;
        }
        await deps.reload();
        deps.toast(text("activatedToast", "Switched provider"), "success");
      } catch (error) {
        deps.toast(error instanceof Error ? error.message : String(error), "error");
      } finally {
        setBusy(false);
      }
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (!armedBtn) return;
    if (
      (event.target as Element | null)?.closest?.("button.provider-auth-icon-btn.is-delete")
      === armedBtn
    ) {
      return;
    }
    disarmDelete();
  });

  return { render, closeForm };
}
