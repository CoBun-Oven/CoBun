import type { DeskControls } from "../WorkbenchDesk.js";
import type { workspaceData } from "./WorkspaceData.js";

export type FilePreview = {
  mime?: string;
  text?: string;
  base64?: string;
  firstPage?: boolean;
  unavailable?: boolean;
  pages?: string[];
  labels?: string[];
  kind?: "sheet" | "slide" | "document";
  redacted?: boolean;
};

type PreviewControls = Pick<DeskControls, "t" | "node" | "button" | "line" | "hint"> & {
  renderRichText: (target: HTMLElement, text: string, streaming: boolean) => void;
  createCodeBlock: (name: string, text: string, streaming: boolean) => HTMLElement;
};

/** Render a masked workspace snapshot without granting it a URL, scripts or network access. */
export function workspaceDocument(path: string, text: string, failed: () => void): HTMLElement {
  if (/\.svg$/i.test(path)) {
    const image = document.createElement("img");
    image.alt = path;
    image.onerror = failed;
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(text);
    return image;
  }

  const frame = document.createElement("iframe");
  frame.title = path;
  frame.setAttribute("sandbox", "");
  frame.referrerPolicy = "no-referrer";
  // Parse only in an inert template. Never adopt workspace nodes into the app.
  const template = document.implementation.createHTMLDocument().createElement("template");
  template.innerHTML = text;
  const nonce = document.querySelector<HTMLLinkElement>("link[nonce]")?.nonce;
  const safe =
    /^(?:id|class|title|alt|lang|dir|width|height|colspan|rowspan|open|role|aria-label)$/;
  for (const element of template.content.querySelectorAll("*")) {
    if (
      element.namespaceURI !== "http://www.w3.org/1999/xhtml"
      || /^(?:script|link|meta|base|embed|iframe|object|template|noscript|noembed|noframes|xmp|plaintext|portal|frame|frameset|fencedframe)$/i
        .test(element.localName)
    ) {
      element.remove();
      continue;
    }
    for (const attr of Array.from(element.attributes)) {
      if (safe.test(attr.name)) continue;
      if (
        element.localName === "img" && attr.name === "src"
        && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(attr.value)
      ) continue;
      element.removeAttribute(attr.name);
    }
    if (nonce && element.localName === "style") element.setAttribute("nonce", nonce);
  }
  const policy =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  frame.srcdoc =
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'
    + policy + '">' + template.innerHTML;
  return frame;
}

/** Use the same local document renderer in the browser, file and output views. */
export function createWorkspacePreview(
  controls: PreviewControls,
  renderDocument: typeof workspaceDocument,
  parseData: typeof workspaceData,
) {
  const { t, node, button, hint, line, createCodeBlock, renderRichText } = controls;
  function renderText(holder: HTMLElement, path: string, text: string) {
    if (text.length > 80000 || text.split("\n").length > 1500)
      holder.append(node("pre", text, "desk-source"));
    else {
      const source = createCodeBlock(path.split(".").pop() || "text", text, false);
      source.querySelector<HTMLButtonElement>(".expand-code")?.click();
      holder.append(source);
    }
  }
  const previewLabel = t("Preview", "预览", "預覽");
  const sourceLabel = t("Source", "源码", "原始碼");
  function drawDocument(
    holder: HTMLElement,
    path: string,
    result: FilePreview,
  ) {
    holder.replaceChildren();
    const unavailable = () =>
      hint(
        t(
          "Preview unavailable here. Try exporting the file.",
          "当前环境无法预览，可尝试导出文件。",
          "目前環境無法預覽，可嘗試匯出檔案。",
        ),
      );
    if (result.unavailable) {
      holder.append(unavailable());
      return;
    }
    if (result.base64 && result.mime) {
      const mime = result.mime;
      const media = mime.startsWith("audio/")
        ? node("audio")
        : mime.startsWith("video/")
        ? node("video")
        : node("img");
      if (media instanceof HTMLImageElement) media.alt = path;
      else {
        media.controls = true;
        media.preload = "metadata";
        media.setAttribute("aria-label", path);
        if (media instanceof HTMLVideoElement) media.playsInline = true;
      }
      media.onerror = () => media.replaceWith(unavailable());
      media.src = "data:" + mime + ";base64," + result.base64;
      holder.append(media);
      if (result.firstPage)
        holder.append(hint(t("PDF · First page", "PDF · 首页预览", "PDF · 首頁預覽")));
      return;
    }
    if (result.redacted)
      holder.append(hint(t("Sensitive values masked", "敏感内容已隐藏", "敏感內容已隱藏")));
    if (result.pages?.length) {
      const pages = result.pages;
      const sheet = result.kind === "sheet";
      const label = sheet ? t("Sheet", "工作表", "工作表") : t("Slide", "幻灯片", "投影片");
      const control = line(
        hint(
          sheet
            ? (pages.length === 1 && result.labels?.[0] || label)
            : t("Text preview", "文本预览", "文字預覽"),
        ),
      );
      const body = node("div", null, "desk-office");
      function show(index: number) {
        body.replaceChildren();
        if (sheet) drawDocument(body, "table.tsv", { text: pages[index] });
        else
          body.append(
            node(
              "article",
              pages[index].trim() || t("No text", "无文字内容", "無文字內容"),
              "desk-prose",
            ),
          );
      }
      if (pages.length > 1) {
        const select = node("select");
        select.setAttribute("aria-label", label);
        pages.forEach((_, i) =>
          select.add(new Option(result.labels?.[i] || label + " " + (i + 1), String(i)))
        );
        select.onchange = () => show(select.selectedIndex);
        control.append(select);
      }
      holder.append(control, body);
      show(0);
      return;
    }
    if (typeof result.text !== "string") throw Error("No preview");
    const text = result.text;
    if (!text) {
      holder.append(hint(t("Empty file", "空文件", "空檔案")));
      return;
    }
    const dataView = parseData(path, text);
    const visual = /\.(?:html?|svg)$/i.test(path);
    const markdown = /\.(?:md|mdown|mdx|markdown|mkd|mkdn)$/i.test(path);
    if (!visual && !markdown && !dataView) return renderText(holder, path, text);
    const stage = node("div", null, "desk-visual");
    const view = button(previewLabel, () => draw(true));
    const source = button(sourceLabel, () => draw(false));
    const modes = line(view, source);
    modes.classList.add("desk-view-mode");
    function draw(render: boolean) {
      view.setAttribute("aria-pressed", String(render));
      source.setAttribute("aria-pressed", String(!render));
      stage.replaceChildren();
      stage.classList.toggle("is-source", !render || !visual);
      if (!render) return renderText(stage, path, text);
      if (markdown) {
        const article = node("article", null, "desk-markdown");
        renderRichText(article, text, false);
        stage.append(article);
        return;
      }
      if (dataView?.formatted) return renderText(stage, "preview.json", dataView.formatted);
      if (dataView?.rows) {
        const table = node("table");
        const wrap = node("div", null, "desk-table");
        wrap.tabIndex = 0;
        wrap.setAttribute("role", "region");
        wrap.setAttribute("aria-label", path);
        dataView.rows.forEach((row, i) => {
          const tr = node("tr");
          for (const cell of row) tr.append(node(i ? "td" : "th", cell));
          table.append(tr);
        });
        wrap.append(table);
        stage.append(wrap);
        if (dataView.limited)
          stage.append(
            hint(
              t(
                "Partial table · See source for all rows",
                "表格仅显示部分行，完整内容见源码",
                "表格僅顯示部分列，完整內容見原始碼",
              ),
            ),
          );
        return;
      }
      const doc = renderDocument(path, text, () => {
        if (stage.contains(doc))
          stage.replaceChildren(
            hint(
              t(
                "Preview unavailable · See source",
                "无法预览，请查看源码",
                "無法預覽，請查看原始碼",
              ),
            ),
          );
      });
      stage.append(doc);
    }
    holder.append(modes, stage);
    draw(true);
  }
  return drawDocument;
}
