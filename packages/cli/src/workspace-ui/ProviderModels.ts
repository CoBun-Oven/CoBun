import type { WebUiProviderProfileSummary } from "../workspace-protocol/ProviderAuth.js";

/** Own a single API editor's draft, including the catalog preview. No write until Save. */
export function bindProviderModels(host: {
  language: () => string;
  discover: (signal: AbortSignal) => Promise<string[] | undefined>;
  feedback: (message?: string) => void;
  change: () => void;
  basic: () => void;
}) {
  const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
    document.querySelector<T>(selector)!;
  const panel = find("#providerAuthModelField");
  const add = find<HTMLButtonElement>("#providerModelAdd");
  const template = find<HTMLTemplateElement>("#providerModelRow");
  const list = find("#providerModelList");
  const input = find<HTMLTextAreaElement>("#providerAuthModel");
  const entry = find(".model-id-entry");
  const auto = find<HTMLInputElement>("#providerAuto");
  const browse = find<HTMLButtonElement>("#providerCatalog");
  const catalogPage = find("#providerCatalogPage");
  const results = find("#providerCatalogResults");
  const search = find<HTMLInputElement>(".model-catalog-search input");
  const magnifier = find<HTMLButtonElement>(".model-catalog-search button");
  const back = find<HTMLButtonElement>("#providerModelsBack");
  const title = find("#providerEditorTitle");
  const save = find<HTMLButtonElement>("#providerAuthSave");
  const tr = (en: string, zh: string, tw = zh) =>
    host.language() === "en" ? en : host.language() === "zh-TW" ? tw : zh;
  let manual: string[] = [];
  let catalog: string[] = [];
  let hidden = new Set<string>();
  let editing = -1;
  let loading: AbortController | undefined;
  let previousTitle = "";
  const savedLabel = save.textContent;
  const feedback = host.feedback;

  function sync() {
    const count = catalog.length;
    const showing = catalog.filter(id => !hidden.has(id)).length;
    find("#providerModelCount").textContent = "· " + manual.length;
    browse.disabled = !auto.checked || !!loading;
    find("#providerCatalog small span").textContent = !auto.checked
      ? manual.length
        ? tr("Custom models only", "仅使用自定义模型", "僅使用自訂模型")
        : tr("Add at least one ID", "请添加至少一个模型 ID", "請新增至少一個模型 ID")
      : loading
      ? tr("Fetching…", "正在获取…", "正在取得…")
      : !count
      ? tr("Fetch models", "获取模型列表", "取得模型清單")
      : showing === count
      ? tr(count + " found", "已发现 " + count + " 个", "已發現 " + count + " 個")
      : showing + " / " + count;
    find(".model-catalog-tools span").textContent = tr("Shown ", "已显示 ", "已顯示 ") + showing
      + " / " + count;
    host.change();
  }

  function motif(id: string) {
    const kind = Array.from(id).reduce((hash, c) => (hash * 37 + c.charCodeAt(0)) >>> 0, 0) % 3;
    const shape = document.createElement("span");
    shape.className = "model-motif";
    shape.dataset.pattern = String(kind);
    shape.setAttribute("aria-hidden", "true");
    for (let n = 0; n < (kind === 2 ? 8 : 3); n++) {
      const line = document.createElement("span");
      line.style.setProperty("--n", String(n));
      shape.append(line);
    }
    return shape;
  }
  function render(focus = false) {
    entry.querySelector(".model-motif")?.remove();
    add.before(entry);
    list.replaceChildren();
    manual.forEach((id, i) => {
      if (i === editing) {
        entry.prepend(motif(id));
        list.append(entry);
        return;
      }
      const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
      row.prepend(motif(id));
      const label = row.querySelector<HTMLButtonElement>(".model-id-name")!;
      label.textContent = id;
      label.onclick = e => {
        if (e.detail === 1 && matchMedia("(hover:hover)").matches) return;
        if (!commit()) return;
        editing = manual.indexOf(id);
        input.value = id;
        entry.hidden = false;
        render(true);
      };
      const remove = row.querySelector<HTMLButtonElement>(".model-id-remove")!;
      remove.setAttribute("aria-label", remove.getAttribute("aria-label") + " " + id);
      remove.onclick = () => {
        manual.splice(i, 1);
        if (editing > i) editing--;
        feedback();
        render();
        (list.querySelectorAll<HTMLButtonElement>(".model-id-name")[i] ?? add).focus({
          preventScroll: true,
        });
      };
      list.append(row);
    });
    if (focus) {
      input.focus({ preventScroll: true });
      input.select();
      if (editing < 0) list.scrollTop = list.scrollHeight;
      else entry.scrollIntoView({ block: "nearest" });
    }
    sync();
  }
  function clear() {
    input.value = "";
    entry.hidden = true;
    editing = -1;
    feedback();
  }
  function commit() {
    if (entry.hidden) return true;
    const ids = input.value.split(/[,，;；\r\n]+/u).map(id => id.trim()).filter(Boolean);
    if (!ids.length) {
      clear();
      return true;
    }
    const others = manual.filter((_, i) => i !== editing);
    const seen = new Set(others);
    const unique = [...new Set(ids)].filter(id => !seen.has(id));
    if (
      ids.some(id =>
        id.length > 200 || id === "__auto__" || Object.hasOwn(Object.prototype, id)
        || /[\s\p{Cc}]/u.test(id) || /^(sk-|Bearer |https?:)/i.test(id)
      )
    ) {
      feedback(
        tr(
          "Check the IDs. Separate them with commas or new lines.",
          "请检查模型 ID，用逗号或换行分隔。",
          "請檢查模型 ID，用逗號或換行分隔。",
        ),
      );
    } else if (others.length + unique.length > 1000) {
      feedback(
        tr("Up to 1,000 custom IDs.", "最多添加 1000 个模型 ID。", "最多新增 1000 個模型 ID。"),
      );
    } else if (editing >= 0 && !unique.length) {
      feedback(tr("This ID is already listed.", "已有相同的模型 ID。"));
    } else {
      others.splice(editing < 0 ? others.length : editing, 0, ...unique);
      manual = others;
      clear();
      return true;
    }
    input.focus();
    return false;
  }
  function finish(again: boolean) {
    if (!commit()) return;
    entry.hidden = !again;
    render(again);
    if (!again) add.focus({ preventScroll: true });
  }
  add.onclick = () => finish(true);
  entry.querySelector("button")!.onclick = () => finish(false);
  input.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      finish(editing < 0 && !!input.value.trim());
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      clear();
      render();
      add.focus();
    }
  };
  input.onpaste = e => {
    const text = e.clipboardData?.getData("text/plain");
    if (!text || !/[，,;；\r\n]/.test(text)) return;
    e.preventDefault();
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    finish(true);
  };

  function filter() {
    const q = search.value.trim().toLowerCase();
    results.replaceChildren();
    results.scrollTop = 0;
    for (const id of catalog) {
      if (!id.toLowerCase().includes(q)) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = id;
      button.setAttribute("aria-pressed", String(!hidden.has(id)));
      button.onclick = () => {
        if (hidden.has(id)) hidden.delete(id);
        else hidden.add(id);
        button.setAttribute("aria-pressed", String(!hidden.has(id)));
        sync();
      };
      results.append(button);
    }
    if (!results.childElementCount)
      results.textContent = tr("No matching models", "没有匹配的模型", "沒有符合的模型");
  }
  function expand(open: boolean) {
    search.hidden = !open;
    magnifier.setAttribute("aria-expanded", String(open));
    if (open) search.focus();
    else {
      search.value = "";
      filter();
      magnifier.focus();
    }
  }
  magnifier.onclick = () => expand(search.hidden === true);
  search.oninput = filter;
  search.onkeydown = e => {
    if (e.key === "Enter") e.preventDefault();
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      expand(false);
    }
  };
  function catalogView(show: boolean) {
    if (show) previousTitle = title.textContent ?? "";
    title.textContent = show
      ? tr("Discovered models", "自动获取的模型", "自動取得的模型")
      : previousTitle;
    back.querySelector("span")!.textContent = show
      ? tr("Advanced", "高级", "進階")
      : tr("Basic", "基本");
    save.textContent = show ? tr("Done", "完成") : savedLabel;
    catalogPage.hidden = !show;
    panel.hidden = show;
    if (show) {
      magnifier.parentElement!.hidden = catalog.length <= 6;
      search.hidden = true;
      search.value = "";
      magnifier.setAttribute("aria-expanded", "false");
      filter();
      back.focus({ preventScroll: true });
    } else {
      results.replaceChildren();
      browse.focus({ preventScroll: true });
    }
    sync();
  }
  function stop() {
    loading?.abort();
    loading = undefined;
  }
  browse.onclick = async () => {
    if (!commit()) return;
    render();
    if (!catalog.length) {
      const controller = new AbortController();
      loading = controller;
      sync();
      try {
        const ids = await host.discover(controller.signal);
        if (controller.signal.aborted || !ids) return;
        catalog = [...new Set(ids)];
        if (!catalog.length) {
          feedback(tr("No models found.", "未获取到模型。", "未取得模型。"));
          return;
        }
      } catch (error) {
        if (!controller.signal.aborted)
          feedback(error instanceof Error ? error.message : String(error));
        return;
      } finally {
        if (loading === controller) {
          loading = undefined;
          sync();
        }
      }
    }
    catalogView(true);
  };
  auto.onchange = () => {
    stop();
    feedback();
    sync();
  };
  function leave() {
    if (!catalogPage.hidden) {
      catalogView(false);
      return;
    }
    if (!commit()) return;
    stop();
    render();
    host.basic();
  }
  back.onclick = leave;
  return {
    reset(existing?: WebUiProviderProfileSummary) {
      stop();
      clear();
      back.querySelector("span")!.textContent = tr("Basic", "基本");
      if (!catalogPage.hidden) catalogView(false);
      auto.checked = existing?.autoDiscover ?? !existing?.manualModelId;
      manual = [
        ...new Set(existing?.modelIds ?? (existing?.manualModelId ? [existing.manualModelId] : [])),
      ];
      catalog = [...new Set(existing?.catalog ?? [])];
      hidden = new Set(existing?.hiddenModels);
      render();
    },
    invalidate() {
      stop();
      catalog = [];
      hidden.clear();
      sync();
    },
    leave,
    stop,
    browsing: () => !catalogPage.hidden,
    valid: () =>
      !loading && (!catalogPage.hidden || manual.length > 0 || !!input.value.trim()
        || auto.checked && (!catalog.length || catalog.some(id => !hidden.has(id)))),
    read() {
      if (!commit()) return;
      render();
      return { modelIds: manual, autoDiscover: auto.checked, hiddenModels: [...hidden] };
    },
  };
}
