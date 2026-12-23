import type { bindProviderModels } from "./ProviderModels.js";
import type {
  ProviderAuthAction,
  ProviderAuthPreset,
  ProviderAuthResult,
  resolveProviderName,
  WebUiProviderProfileSummary,
} from "../workspace-protocol/ProviderAuth.js";

/** Manage in-app Settings -> Models & Reasoning -> API Keys without exposing plaintext secrets. */
export function createProviderAuthController(deps: {
  modelEditor: typeof bindProviderModels;
  language: () => string;
  hearthBalance: (revision: string, signal: AbortSignal) => Promise<number | null>;
  request: (
    payload: ProviderAuthAction,
    signal?: AbortSignal,
    onDeviceCode?: (code: string) => void,
  ) => Promise<ProviderAuthResult>;
  presets: readonly ProviderAuthPreset[];
  resolveProviderName: typeof resolveProviderName;
  reload: () => Promise<unknown>;
  toast: (message: string, kind?: string) => void;
}) {
  const section = document.getElementById("providerAuthSection");
  const list = document.getElementById("providerAuthList");
  const oauthList = document.getElementById("oauthAccountList");
  const connect = document.querySelector<HTMLButtonElement>("#oauthConnect");
  const pending = document.getElementById("oauthPending");
  const oauthPicker = document.querySelector<HTMLDialogElement>("#oauthPicker");
  const oauthChoices = Array.from(
    oauthPicker?.querySelectorAll<HTMLButtonElement>("[data-oauth]") ?? [],
  );
  const oauthId = (choice: HTMLButtonElement) =>
    choice.dataset.oauth === "chatgpt" ? "chatgpt" : "oauth-" + choice.dataset.oauth;
  const oauthLabel = (choice: HTMLButtonElement) =>
    [choice.closest('[role="group"]')?.getAttribute("aria-label"), choice.textContent]
      .filter(Boolean).join(" · ");
  const regionChoices = oauthChoices.filter(choice => choice.closest(".oauth-regions"));
  let authorization: AbortController | undefined;
  const accountList = document.getElementById("hearthAccountList");
  const addBtn = document.getElementById("providerAuthAddBtn") as HTMLButtonElement | null;
  const form = document.getElementById("providerAuthForm") as HTMLFormElement | null;
  const picker = document.getElementById("providerPicker") as HTMLDialogElement | null;
  const editor = document.getElementById("providerEditor") as HTMLDialogElement | null;
  const editorTitle = document.getElementById("providerEditorTitle");
  const backBtn = document.getElementById("providerAuthBack") as HTMLButtonElement | null;
  const keyLabel = document.getElementById("providerAuthKeyLabel");
  const builtinChoices = document.getElementById("providerBuiltinChoices");
  const nameError = document.getElementById("providerNameError");
  const nameField = document.getElementById("providerAuthNameField");
  const nameInput = document.getElementById("providerAuthName") as HTMLInputElement | null;
  const protocol = document.getElementById("providerProtocol");
  const formats = Array.from(protocol?.querySelectorAll<HTMLButtonElement>("[data-format]") ?? []);
  let format: "auto" | "chat-completions" | "responses" = "auto";
  const selectFormat = (value?: string) => {
    format = value === "responses" || value === "chat-completions" ? value : "auto";
    for (const button of formats) {
      const selected = format === button.dataset.format;
      button.setAttribute("aria-pressed", String(selected));
      button.classList.toggle("is-active", selected);
    }
  };
  for (const button of formats)
    button.addEventListener("click", () => selectFormat(button.dataset.format));
  const baseUrlInput = document.getElementById("providerAuthBaseUrl") as HTMLInputElement | null;
  const modelBack = document.getElementById("providerModelsBack");
  const keyField = document.getElementById("providerAuthKeyField");
  const keyInput = document.getElementById("providerAuthKey") as HTMLInputElement | null;
  const keyToggle = document.getElementById("providerAuthKeyToggle") as HTMLButtonElement | null;
  const cancelBtn = document.getElementById("providerAuthCancel") as HTMLButtonElement | null;
  const saveBtn = document.getElementById("providerAuthSave") as HTMLButtonElement | null;
  const signIn = document.getElementById("hearthSignIn") as HTMLButtonElement | null;
  const contact = document.getElementById("hearthContact") as HTMLInputElement | null;
  const password = document.getElementById("hearthPassword") as HTMLInputElement | null;
  const dialog = document.getElementById("hearthDialog") as HTMLDialogElement | null;
  const hearthForm = document.getElementById("hearthForm") as HTMLFormElement | null;
  const hearthSubmit = document.getElementById("hearthSubmit") as HTMLButtonElement | null;
  const hearthFeedback = document.getElementById("hearthFeedback");
  const hearthClose = document.getElementById("hearthClose") as HTMLButtonElement | null;
  const reveal = document.getElementById("hearthReveal") as HTMLButtonElement | null;
  const feedback = document.getElementById("providerAuthFeedback");

  const choices = new Map<string, HTMLButtonElement>();
  for (const button of picker?.querySelectorAll<HTMLButtonElement>("[data-preset]") ?? []) {
    const id = button.dataset.preset;
    if (id && deps.presets.some(preset => preset === id)) choices.set(id, button);
  }
  const builtins = Array.from(choices, ([id, button]) => ({
    id,
    button,
    name: button.dataset.title,
  }))
    .filter(item => !item.id.startsWith("custom-"));
  let selectedPreset: ProviderAuthPreset | undefined;
  let opener: HTMLButtonElement | null = null;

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
      if (armedBtn.dataset.signOut)
        armedBtn.textContent = armedBtn.dataset.signOutLabel ?? text("signOut", "Sign out");
      if (armedBtn.dataset.baseAriaLabel) {
        armedBtn.setAttribute("aria-label", armedBtn.dataset.baseAriaLabel);
      }
      armedBtn = null;
    }
  };

  const bindReveal = (field: HTMLInputElement | null, button: HTMLButtonElement | null) => {
    const show = (visible: boolean) => {
      if (!field || !button) return;
      field.type = visible ? "text" : "password";
      button.textContent = (visible ? button.dataset.hide : button.dataset.show) ?? "";
      button.setAttribute(
        "aria-label",
        (visible ? button.dataset.hideLabel : button.dataset.showLabel) ?? "",
      );
    };
    button?.addEventListener("click", () => show(field?.type === "password"));
    return show;
  };
  const showKey = bindReveal(keyInput, keyToggle);
  const showPassword = bindReveal(password, reveal);

  const bindModelPage = (id: string, input: HTMLElement | null) => {
    const button = document.querySelector<HTMLButtonElement>("#" + id + "Page");
    const basic = document.getElementById(id + "Basic");
    const advanced = document.getElementById(id + "Advanced");
    const show = (open: boolean, focus = true) => {
      if (!button || !basic || !advanced) return;
      basic.inert = open;
      advanced.inert = !open;
      if (id === "providerAuth" && modelBack) modelBack.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      if (focus) (open ? input : button)?.focus({ preventScroll: true });
    };
    button?.addEventListener("click", () => show(!!advanced?.inert));
    return { button, show, isOpen: () => !!basic?.inert };
  };
  const apiPage = bindModelPage("providerAuth", document.getElementById("providerModelAdd"));
  apiPage.button?.addEventListener("click", () => showKey(false));
  form?.addEventListener("invalid", () => {
    if (apiPage.isOpen()) apiPage.show(false, false);
  }, true);
  editor?.addEventListener("keydown", event => {
    if (event.key === "Escape" && apiPage.isOpen() && !busy && !event.isComposing) {
      event.preventDefault();
      models.leave();
    }
  });

  const closeForm = () => {
    models.stop();
    if (editor?.open) editor.close();
    if (picker?.open) picker.close();
    form?.reset();
    showKey(false);
    selectedPreset = undefined;
    editingId = "";
    setFeedback();
    opener?.focus({ preventScroll: true });
    opener = null;
  };

  const setHearthFeedback = (message = "") => {
    if (!hearthFeedback) return;
    hearthFeedback.textContent = message;
    hearthFeedback.hidden = !message;
  };

  const syncHearthSubmit = () => {
    if (hearthSubmit) hearthSubmit.disabled = busy || !contact?.value.trim() || !password?.value;
  };
  hearthForm?.addEventListener("input", () => {
    setHearthFeedback();
    syncHearthSubmit();
  });
  hearthForm?.addEventListener("change", syncHearthSubmit);

  const closeHearth = () => {
    if (!dialog?.open) return;
    hearthForm?.reset();
    showPassword(false);
    setHearthFeedback();
    dialog.close();
    if (!signIn?.hidden) signIn?.focus({ preventScroll: true });
  };

  const openHearth = () => {
    if (busy || !dialog || dialog.open) return;
    disarmDelete();
    showPassword(false);
    dialog.showModal();
    syncHearthSubmit();
    contact?.focus();
  };
  signIn?.addEventListener("click", openHearth);
  // Keep shortcuts and dismissal within the topmost dialog.
  const bindDialog = (
    modal: HTMLDialogElement | null,
    close: HTMLElement | null,
    dismiss: () => void,
  ) => {
    const cancel = () => {
      if (!busy) dismiss();
    };
    close?.addEventListener("click", cancel);
    modal?.addEventListener("keydown", event => event.stopPropagation());
    modal?.addEventListener("cancel", event => {
      event.preventDefault();
      cancel();
    });
    modal?.addEventListener("click", event => {
      if (event.target === modal) cancel();
    });
    document.addEventListener("cobun:surface-change", () => {
      if (modal?.open) dismiss();
    });
  };
  bindDialog(dialog, hearthClose, closeHearth);
  bindDialog(oauthPicker, document.getElementById("oauthPickerClose"), () => {
    if (!oauthPicker?.open) return;
    oauthPicker.close();
    if (!connect?.hidden) connect?.focus({ preventScroll: true });
  });
  bindDialog(picker, document.getElementById("providerPickerClose"), closeForm);
  bindDialog(editor, cancelBtn, closeForm);

  const syncSave = () => {
    if (!saveBtn || !nameInput || !baseUrlInput || !keyInput || !keyLabel) return;
    const existing = profiles.find(item => item.id === editingId);
    const url = baseUrlInput.value.trim();
    const keep = existing?.hasKey && existing.baseUrl.replace(/\/$/, "") === url.replace(/\/$/, "");
    keyInput.required = !keyField?.hidden && !keep;
    keyLabel.textContent = keep
      ? text("keyKeep", "API key (leave blank to keep)")
      : text("keyLabel", "API key");
    const custom = selectedPreset === "custom-openai" || selectedPreset === "custom-anthropic";
    const name = selectedPreset && choices.get(selectedPreset)?.dataset.title;
    keyInput.placeholder = keep ? " " : custom || !name
      ? text("customKey", "Paste your API key")
      : text("keyPlaceholder", "Paste your {name} API key").replace("{name}", name);
    const duplicate = nameInput.required && deps.resolveProviderName(
      nameInput.value,
      [...builtins, ...profiles],
      editingId,
    ).duplicate;
    if (nameError) nameError.hidden = !duplicate;
    nameInput.setAttribute("aria-invalid", String(duplicate));
    saveBtn.disabled = busy || (selectedPreset === "google-cloud" && url.includes("PROJECT_ID"))
      || (custom && !models.valid()) || duplicate || !url
      || (nameInput.required && !nameInput.value.trim())
      || (keyInput.required && !keyInput.value.trim());
  };

  const connection = () => {
    const apiKey = keyInput?.value.trim();
    const name = nameInput?.value.trim();
    return {
      ...(editingId ? { providerId: editingId } : {}),
      ...(name ? { name } : {}),
      ...(apiKey ? { apiKey } : {}),
      baseUrl: baseUrlInput?.value.trim() ?? "",
    };
  };
  const models = deps.modelEditor({
    feedback: setFeedback,
    change: syncSave,
    language: deps.language,
    basic: () => apiPage.show(false),
    async discover(signal) {
      if (!selectedPreset || !form?.reportValidity()) return;
      const result = await deps.request({
        action: "discover",
        preset: selectedPreset,
        ...connection(),
      }, signal);
      if (!result.ok)
        throw new Error(result.message || text("saveError", "Could not load models."));
      return result.catalog ?? [];
    },
  });

  const endpoint = (button: HTMLButtonElement, existing?: WebUiProviderProfileSummary) =>
    (button.dataset.fixedUrl !== "true" && existing?.baseUrl) || button.dataset.baseUrl || "";

  const openForm = (id: string, existing?: WebUiProviderProfileSummary) => {
    const spec = choices.get(id);
    const preset = deps.presets.find(item => item === id);
    if (
      busy || !spec || !preset || !editor || !form || !baseUrlInput || !nameInput || !keyInput
      || !editorTitle || !backBtn || !keyLabel || !nameField || !keyField
    ) return;
    disarmDelete();
    backBtn.hidden = !picker?.open;
    if (picker?.open) picker.close();
    editingId = existing?.id ?? "";
    selectedPreset = preset;
    models.reset(existing);
    const custom = preset === "custom-openai" || preset === "custom-anthropic";
    const needsKey = spec.dataset.needsKey === "true";
    const label = spec.dataset.title || id;
    editorTitle.textContent = existing ? text("edit", "Edit") + " · " + existing.name : label;
    if (protocol) {
      protocol.hidden = !["openai", "custom-openai", "deepseek", "tokendance"].includes(preset)
        || existing?.apiFormat === "anthropic";
      selectFormat(
        existing?.apiFormat ?? (preset === "deepseek" || (!existing && preset !== "tokendance")
          ? "auto"
          : "chat-completions"),
      );
    }
    apiPage.show(false, false);
    if (apiPage.button) apiPage.button.hidden = !custom;
    nameField.hidden = !custom;
    nameInput.required = custom;
    nameInput.value = custom ? existing?.name ?? "" : "";
    baseUrlInput.type = preset === "google-cloud" ? "text" : "url";
    baseUrlInput.value = endpoint(spec, existing);
    baseUrlInput.readOnly = spec.dataset.fixedUrl === "true";
    const fixedUrl = document.getElementById("providerAuthFixedUrl");
    if (fixedUrl) {
      const url = baseUrlInput.readOnly ? baseUrlInput.value : "";
      const path = url.indexOf("/", url.indexOf("://") + 3);
      fixedUrl.classList.toggle("long-url", url.length > 44);
      if (path > 0) {
        fixedUrl.replaceChildren(
          url.slice(0, path),
          document.createElement("wbr"),
          url.slice(path),
        );
      } else fixedUrl.textContent = url;
    }
    keyField.hidden = !needsKey;
    keyInput.value = "";
    syncSave();
    showKey(false);
    editor.showModal();
    editor.scrollTop = 0;
    const project = baseUrlInput.value.indexOf("PROJECT_ID");
    if (preset === "google-cloud" && project >= 0) {
      baseUrlInput.focus();
      baseUrlInput.setSelectionRange(project, project + "PROJECT_ID".length);
    } else (custom && !existing ? nameInput : needsKey ? keyInput : baseUrlInput).focus();
  };

  const setBusy = (next: boolean) => {
    busy = next;
    if (connect) connect.disabled = next && !authorization;
    if (addBtn) addBtn.disabled = next;
    if (signIn) signIn.disabled = next;
    if (contact) contact.readOnly = next;
    if (password) password.readOnly = next;
    if (hearthClose) hearthClose.disabled = next;
    if (reveal) reveal.disabled = next;
    syncHearthSubmit();
    if (hearthSubmit) {
      hearthSubmit.textContent = next
        ? text("signingIn", "Signing in…")
        : text("signIn", "Sign in");
    }
    if (saveBtn) {
      syncSave();
      saveBtn.textContent = next ? text("saving", "Saving…") : text("save", "Save");
    }
    if (cancelBtn) cancelBtn.disabled = next;
    if (backBtn) backBtn.disabled = next;
    if (apiPage.button) apiPage.button.disabled = next;
    const advanced = document.getElementById("providerAuthModelField");
    if (advanced) advanced.inert = next;
    if (modelBack) modelBack.inert = next;
    if (keyToggle) keyToggle.disabled = next;
    for (const option of formats) option.disabled = next;
    if (baseUrlInput) baseUrlInput.disabled = next;
    for (const input of [keyInput, nameInput]) {
      if (input) input.readOnly = next;
    }
    for (
      const button of section?.querySelectorAll<HTMLButtonElement>("[data-provider-action]") ?? []
    ) button.disabled = next;
  };

  const formatHost = (url: string) => {
    try {
      return new URL(url).host;
    } catch {
      return "";
    }
  };

  let stopBalance: (() => void) | undefined;
  const mountBalance = (row: HTMLElement, revision: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.id = "hearthBalance";
    const refreshLabel = text("refreshBalance", "Refresh Hearth balance");
    const controller = new AbortController();
    const currency = { style: "currency", currency: "USD" } as const;
    const cents = new Intl.NumberFormat("en-US", currency);
    const precise = new Intl.NumberFormat("en-US", { ...currency, maximumFractionDigits: 6 });
    const label = document.createElement("span");
    label.textContent = text("balance", "Balance");
    const summary = document.createElement("span");
    const detail = document.createElement("span");
    summary.className = "balance-summary";
    detail.className = "balance-precise";
    button.append(label, " ", summary, detail);
    const display = (amount: string, exact = amount) => {
      summary.textContent = amount;
      detail.textContent = exact;
      button.setAttribute("aria-label", label.textContent + " " + exact + " · " + refreshLabel);
    };
    display("…");
    row.querySelector(".provider-auth-lead")?.append(button);
    const refresh = async () => {
      if (button.hasAttribute("aria-busy") || controller.signal.aborted) return;
      button.setAttribute("aria-busy", "true");
      const micros = await deps.hearthBalance(revision, controller.signal).catch(() => null);
      if (controller.signal.aborted) return;
      if (micros === null) display("—");
      else {
        const dollars = micros / 1e6;
        const amount = micros > 0 && micros < 5000 ? "<$0.01" : cents.format(dollars);
        display(amount, precise.format(dollars));
      }
      button.removeAttribute("aria-busy");
    };
    button.addEventListener("click", refresh);
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void refresh();
    });
    observer.observe(button);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  };

  const render = (items: WebUiProviderProfileSummary[]) => {
    profiles = items.filter(p => p.hasKey || p.savedProfile);
    // Keep the template available for editing even when it leaves the add dialog.
    const configured = new Set(profiles.map(item => item.id));
    builtinChoices?.replaceChildren(
      ...builtins.filter(item => !configured.has(item.id)).map(item => item.button),
    );
    if (editor?.open) syncSave();
    const account = profiles.find(p => p.hearthAccount);
    if (signIn) signIn.hidden = Boolean(account?.hasKey);
    if (!list || !accountList) return;
    disarmDelete();
    const buildRow = (item: WebUiProviderProfileSummary, regions?: HTMLButtonElement[]) => {
      const row = document.createElement("div");
      row.className = "provider-auth-row";
      const lead = document.createElement("span");
      lead.className = "provider-auth-lead";
      const title = document.createElement("strong");
      const isOAuth = item.keySource === "oauth";
      const choice = isOAuth && oauthChoices.find(button => oauthId(button) === item.id);
      title.textContent = regions
        ? "MiniMax"
        : choice
        ? oauthLabel(choice)
        : item.name;
      lead.append(title);

      const host = !isOAuth && formatHost(item.baseUrl);
      if (host) {
        const meta = document.createElement("span");
        meta.className = "provider-auth-host";
        meta.textContent = host;
        lead.append(meta);
      }

      const actions = document.createElement("span");
      actions.className = "provider-auth-actions";
      if (!item.hearthAccount && item.keySource !== "oauth") {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "provider-auth-icon-btn";
        editBtn.dataset.providerAction = "edit";
        editBtn.setAttribute("aria-haspopup", "dialog");
        editBtn.setAttribute("aria-controls", "providerEditor");
        editBtn.dataset.providerId = item.id;
        editBtn.setAttribute("aria-label", text("edit", "Edit") + " · " + item.name);
        editBtn.innerHTML = editSvg;
        actions.append(editBtn);
      }
      const addDelete = (region?: HTMLButtonElement) => {
        if (!item.savedProfile && item.keySource !== "keychain") return;
        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "provider-auth-icon-btn is-delete";
        deleteBtn.dataset.providerAction = "delete";
        deleteBtn.dataset.providerId = region ? oauthId(region) : item.id;
        deleteBtn.setAttribute("aria-label", text("delete", "Delete") + " · " + item.name);
        if (item.hearthAccount || item.keySource === "oauth") {
          deleteBtn.dataset.signOut = region
            ? oauthLabel(region)
            : item.hearthAccount
            ? "Hearth"
            : title.textContent;
          deleteBtn.className = "provider-auth-signout";
          deleteBtn.textContent = deleteBtn.dataset.signOutLabel = region
            ? text("signOutRegion", "Sign out of {region}").replace(
              "{region}",
              region.textContent ?? "",
            )
            : text("signOut", "Sign out");
          deleteBtn.setAttribute(
            "aria-label",
            deleteBtn.textContent + " · " + deleteBtn.dataset.signOut,
          );
        } else deleteBtn.innerHTML = deleteSvg;
        actions.append(deleteBtn);
      };
      if (regions) regions.forEach(addDelete);
      else addDelete();

      row.append(lead, actions);
      return row;
    };
    stopBalance?.();
    stopBalance = undefined;
    accountList.hidden = !account;
    accountList.replaceChildren(...(account ? [buildRow(account)] : []));
    if (account?.hasKey && account.hearthRevision && accountList.firstElementChild) {
      stopBalance = mountBalance(accountList, account.hearthRevision);
    }
    const oauth = profiles.filter(p => p.keySource === "oauth");
    for (const choice of oauthChoices) choice.hidden = oauth.some(p => p.id === oauthId(choice));
    if (connect) connect.hidden = oauthChoices.every(choice => choice.hidden);
    if (oauthList) {
      oauthList.hidden = !oauth.length;
      const connectedRegions = regionChoices.filter(choice => choice.hidden);
      let grouped = false;
      oauthList.replaceChildren(...oauth.flatMap(item => {
        if (
          connectedRegions.length < 2
          || !connectedRegions.some(choice => oauthId(choice) === item.id)
        )
          return [buildRow(item)];
        if (grouped) return [];
        grouped = true;
        return [buildRow(item, connectedRegions)];
      }));
    }
    const rows = profiles.filter(p => !p.hearthAccount && p.keySource !== "oauth").map(item =>
      buildRow(item)
    );
    list.hidden = !rows.length;
    list.replaceChildren(...rows);
  };

  connect?.addEventListener("click", () => {
    if (authorization) {
      authorization.abort();
      return;
    }
    if (busy || !oauthPicker) return;
    disarmDelete();
    oauthPicker.showModal();
    oauthChoices.find(button => !button.hidden)?.focus();
  });

  for (const choice of oauthChoices)
    choice.addEventListener("click", async () => {
      if (!connect || busy || choice.hidden || !oauthPicker?.open) return;
      const providerId = choice.dataset.oauth;
      if (
        providerId !== "chatgpt" && providerId !== "minimax-cn" && providerId !== "minimax"
        && providerId !== "huggingface" && providerId !== "openrouter"
      ) return;
      oauthPicker.close();
      const label = Array.from(connect.childNodes);
      authorization = new AbortController();
      const { signal } = authorization;
      setBusy(true);
      const hint = pending?.textContent ?? "";
      if (pending) pending.hidden = false;
      connect.removeAttribute("aria-haspopup");
      connect.textContent = text("oauthCancel", "Cancel");
      connect.focus();
      try {
        const result = await deps.request(
          providerId === "chatgpt"
            ? { action: "chatgpt-login" }
            : { action: "oauth-login", providerId },
          signal,
          code => {
            if (pending && !signal.aborted)
              pending.textContent = text("pairing", "Pairing code {code}").replace("{code}", code);
          },
        );
        if (signal.aborted) return;
        if (!result.ok) {
          deps.toast(result.message || text("oauthError", "Could not connect."), "error");
          return;
        }
        window.dispatchEvent(new Event("cobun:oauth-connected"));
        await deps.reload();
        const welcome = document.querySelector<HTMLDialogElement>("#oauthWelcome");
        if (
          providerId === "chatgpt" && result.firstSignIn && welcome
          && section?.getClientRects().length
        ) welcome.showModal();
        else
          deps.toast(
            text("oauthSuccess", "{name} connected.").replace("{name}", oauthLabel(choice)),
            "success",
          );
      } catch (error) {
        if (!signal.aborted)
          deps.toast(
            error instanceof Error ? error.message : text("oauthError", "Could not connect."),
            "error",
          );
      } finally {
        authorization = undefined;
        connect.replaceChildren(...label);
        connect.setAttribute("aria-haspopup", "dialog");
        if (pending) {
          pending.hidden = true;
          pending.textContent = hint;
        }
        setBusy(false);
        if (signal.aborted) await deps.reload().catch(() => undefined);
      }
    });

  const openPicker = (focus?: HTMLButtonElement) => {
    if (!picker || busy) return;
    disarmDelete();
    opener = addBtn;
    picker.showModal();
    (focus?.isConnected ? focus : picker.querySelector<HTMLButtonElement>("[data-preset]"))
      ?.focus();
  };
  addBtn?.addEventListener("click", () => openPicker());
  for (const [id, button] of choices) {
    const meta = button.querySelector("small");
    if (meta) meta.textContent = formatHost(endpoint(button));
    button.addEventListener("click", () => openForm(id));
  }
  backBtn?.addEventListener("click", () => {
    if (busy || !selectedPreset) return;
    if (apiPage.isOpen()) return models.leave();
    const previous = choices.get(selectedPreset);
    closeForm();
    openPicker(previous);
  });
  form?.addEventListener("input", event => {
    if (event.target === baseUrlInput || event.target === keyInput) models.invalidate();
    setFeedback();
    syncSave();
  });
  form?.addEventListener("change", syncSave);

  hearthForm?.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !dialog?.open) return;
    if (!contact?.value.trim()) return contact?.focus();
    if (!password?.value) return password?.focus();
    const payload = {
      action: "hearth-login" as const,
      contact: contact.value.trim(),
      password: password.value,
      activate: !profiles.some(p => p.active && p.hasKey),
    };
    password.value = "";
    showPassword(false);
    setHearthFeedback();
    setBusy(true);
    try {
      const result = await deps.request(payload);
      if (!result.ok) throw new Error(result.message || text("saveError", "Could not sign in."));
      closeHearth();
      await deps.reload();
      deps.toast(
        text("signedIn", "Signed in to Hearth") + " · " + result.discoveredModels + " "
          + text("modelsUnit", "models"),
        "success",
      );
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : text("saveError", "Could not sign in.");
      if (dialog.open) setHearthFeedback(message);
      else deps.toast(message, "error");
    } finally {
      setBusy(false);
      if (dialog.open) password.focus();
      else if (signIn?.hidden && section?.getClientRects().length)
        accountList?.querySelector<HTMLButtonElement>("button[data-sign-out]")?.focus({
          preventScroll: true,
        });
    }
  });

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || saveBtn?.disabled || !editor?.open || !selectedPreset || !baseUrlInput) return;
    if (models.browsing()) return models.leave();
    const preset = selectedPreset;
    const selection = preset.startsWith("custom-") ? models.read() : {};
    if (!selection || saveBtn?.disabled) return;
    const returnTo = opener;
    showKey(false);
    setFeedback();
    setBusy(true);
    try {
      const result = await deps.request({
        action: "save",
        preset,
        ...connection(),
        ...selection,
        ...(protocol && !protocol.hidden ? { apiFormat: format } : {}),
        activate: !profiles.some(p => p.active && p.hasKey),
      });
      if (!result?.ok) {
        throw new Error(result?.message || text("saveError", "Could not save provider."));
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
      const message = error instanceof Error ? error.message : String(error);
      if (editor.open) setFeedback(message);
      else deps.toast(message, "error");
    } finally {
      setBusy(false);
      if (!editor.open && section?.getClientRects().length) {
        (returnTo?.isConnected ? returnTo : addBtn)?.focus({ preventScroll: true });
      }
    }
  });

  section?.addEventListener("click", async (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>(
      "[data-provider-action]",
    );
    if (!button || busy) return;
    const action = button.dataset.providerAction;
    const providerId = button.dataset.providerId || "";
    if (!providerId) return;
    if (action === "edit") {
      const target = profiles.find((item) => item.id === providerId);
      if (!target || target.hearthAccount || target.keySource === "oauth") return;
      opener = button;
      const id = choices.has(target.id)
        ? target.id
        : target.type === "anthropic-compatible"
        ? "custom-anthropic"
        : "custom-openai";
      openForm(id, target);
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
        if (button.dataset.signOut) {
          button.textContent = text("confirmOut", "Confirm sign out");
          button.setAttribute("aria-label", button.textContent + " · " + button.dataset.signOut);
        }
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
        if (result.message) {
          deps.toast(result.message, "error");
          return;
        }
        deps.toast(
          button.dataset.signOut
            ? text("signedOut", "Signed out on this device")
            : text("deletedToast", "Credential removed"),
          "success",
        );
      } catch (error) {
        deps.toast(error instanceof Error ? error.message : String(error), "error");
      } finally {
        setBusy(false);
      }
      return;
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (!armedBtn) return;
    if (
      (event.target as Element | null)?.closest?.("button[data-provider-action=delete]")
      === armedBtn
    ) {
      return;
    }
    disarmDelete();
  });

  function openKeyEditor(providerId: string) {
    const builtin = builtins.find(item => item.id === providerId);
    if (builtin?.button.dataset.needsKey !== "true") return;
    const existing = profiles.find(item => item.id === providerId);
    opener = addBtn;
    openForm(providerId, existing);
  }

  return {
    render,
    closeForm,
    openKeyEditor,
    builtinName: (id: string) => builtins.find(item => item.id === id)?.name,
  };
}
