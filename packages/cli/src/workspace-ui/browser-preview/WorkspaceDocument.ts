import type { OfficeLayout, OfficeStyle } from "../../workspace-protocol/OfficeLayout.js";
import type { DeskControls } from "../WorkbenchDesk.js";
import type { workspaceData } from "./WorkspaceData.js";

export type FilePreview = {
  mime?: string;
  text?: string;
  base64?: string;
  streamUrl?: string;
  unavailable?: boolean;
  pages?: string[];
  labels?: string[];
  layouts?: (OfficeLayout | null)[];
  kind?: "sheet" | "slide" | "document";
  redacted?: boolean;
};

type PreviewControls = Pick<DeskControls, "t" | "node" | "button" | "line" | "hint"> & {
  renderRichText: (target: HTMLElement, text: string, streaming: boolean) => void;
  createCodeBlock: (name: string, text: string, streaming: boolean) => HTMLElement;
};

/** Render a masked workspace snapshot without granting it a URL, scripts or network access. */
export function workspaceDocument(
  path: string,
  text: string,
  failed: () => void,
  backdropMode?: "transparent" | "original",
): HTMLElement {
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

  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const blockedHtmlTags =
    /^(?:script|link|meta|base|embed|iframe|object|template|noscript|noembed|noframes|xmp|plaintext|portal|frame|frameset|fencedframe)$/i;
  const safeHtmlAttr =
    /^(?:id|class|title|alt|lang|dir|width|height|colspan|rowspan|open|role|aria-label|aria-hidden|aria-labelledby|aria-describedby|type|value|placeholder|checked|disabled|readonly|selected|min|max|step|rows|cols|start|reversed|datetime|scope|headers|summary|abbr|tabindex)$/;
  const safeSvgTag =
    /^(?:svg|g|path|circle|ellipse|rect|line|polyline|polygon|text|tspan|defs|lineargradient|radialgradient|stop|clippath|mask|pattern|symbol|use|title|desc|marker|filter|fegaussianblur|feoffset|feblend|fecolormatrix|fedropshadow|femerge|femergenode|feflood|fecomposite)$/;
  const safeSvgAttr =
    /^(?:id|class|viewbox|width|height|x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|d|points|fill|fill-opacity|fill-rule|stroke|stroke-width|stroke-opacity|stroke-linecap|stroke-linejoin|stroke-dasharray|stroke-dashoffset|stroke-miterlimit|opacity|transform|offset|stop-color|stop-opacity|gradientunits|gradienttransform|spreadmethod|clip-path|clip-rule|mask|filter|preserveaspectratio|text-anchor|dominant-baseline|font-size|font-weight|font-family|letter-spacing|dx|dy|xmlns|role|aria-label|aria-hidden|stddeviation|in|in2|result|mode|operator|flood-color|flood-opacity|values|type|marker-start|marker-mid|marker-end|refx|refy|markerwidth|markerheight|orient|patternunits|fx|fy|fr)$/;
  const unsafeCss =
    /(?:@import|expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|<\/style|<!--|-->)/i;
  const externalCssUrl = /url\s*\(\s*(?!['"]?#)/i;
  const externalSheetUrl =
    /url\s*\(\s*(?!['"]?(?:#|data:image\/(?:png|jpeg|webp|gif);base64,))[^)]*\)/gi;

  const cleanInlineStyle = (raw: string): string => {
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    const kept: string[] = [];
    for (const part of stripped.split(";")) {
      const decl = part.trim();
      if (!decl || /[{}]/.test(decl) || unsafeCss.test(decl)) continue;
      const colon = decl.indexOf(":");
      if (colon <= 0) continue;
      const prop = decl.slice(0, colon).trim();
      const val = decl.slice(colon + 1).trim();
      if (!/^(?:--[a-z0-9_-]+|[a-z-]+)$/i.test(prop) || !val || externalCssUrl.test(val)) continue;
      kept.push(prop + ":" + val);
    }
    return kept.join(";");
  };
  const cleanStyleSheet = (css: string): string =>
    css
      .replace(/<\/style/gi, "")
      .replace(/@import\b[^;{}]*(?:;|$)/gi, "")
      .replace(/(?:expression\s*\(|behavior\s*:|-moz-binding\s*:)/gi, "none")
      .replace(externalSheetUrl, "url()");

  const nonce = document.querySelector<HTMLLinkElement>("link[nonce]")?.nonce;
  const hoistedRules: string[] = [];
  const hoistedClasses = new Map<string, string>();
  const authorStyles: string[] = [];
  const hoistStyle = (element: Element, rawStyle: string) => {
    const cleaned = cleanInlineStyle(rawStyle);
    if (!cleaned) return;
    let cls = hoistedClasses.get(cleaned);
    if (!cls) {
      cls = "cb-s" + hoistedClasses.size;
      hoistedClasses.set(cleaned, cls);
      hoistedRules.push("." + cls + "." + cls + "{" + cleaned + "}");
    }
    const existing = element.getAttribute("class");
    element.setAttribute("class", existing ? existing + " " + cls : cls);
  };

  // Parse only in an inert document. Never adopt workspace nodes into the app.
  const parsed = typeof DOMParser !== "undefined"
    ? new DOMParser().parseFromString(text, "text/html")
    : (() => {
      const doc = document.implementation.createHTMLDocument();
      const tpl = doc.createElement("template");
      tpl.innerHTML = text;
      doc.body.append(tpl.content);
      return doc;
    })();
  for (const element of Array.from(parsed.querySelectorAll("*"))) {
    if (!element.isConnected) continue;
    if (element.namespaceURI === SVG_NS) {
      const tag = element.localName.toLowerCase();
      if (!safeSvgTag.test(tag)) {
        element.remove();
        continue;
      }
      for (const attr of Array.from(element.attributes)) {
        const lower = attr.name.toLowerCase();
        if (lower === "style") {
          hoistStyle(element, attr.value);
          element.removeAttribute(attr.name);
          continue;
        }
        if (
          tag === "use" && (lower === "href" || lower === "xlink:href")
          && /^#[A-Za-z_][\w:-]*$/.test(attr.value.trim())
        ) continue;
        if (safeSvgAttr.test(lower) && !externalCssUrl.test(attr.value)) continue;
        element.removeAttribute(attr.name);
      }
      continue;
    }
    if (element.namespaceURI !== XHTML_NS || blockedHtmlTags.test(element.localName)) {
      element.remove();
      continue;
    }
    for (const attr of Array.from(element.attributes)) {
      const lower = attr.name.toLowerCase();
      if (lower === "style") {
        hoistStyle(element, attr.value);
        element.removeAttribute(attr.name);
        continue;
      }
      if (safeHtmlAttr.test(lower)) continue;
      if (
        element.localName === "img" && lower === "src"
        && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(attr.value)
      ) continue;
      element.removeAttribute(attr.name);
    }
    if (element.localName === "style") {
      const cleaned = cleanStyleSheet(element.textContent || "");
      element.textContent = cleaned;
      authorStyles.push(cleaned);
      if (nonce) element.setAttribute("nonce", nonce);
    }
  }
  const rootTheme = document.documentElement?.dataset?.theme;
  const isDark = rootTheme === "dark"
    || (rootTheme !== "light"
      && typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const previewMode = backdropMode
    ?? (document.documentElement?.dataset?.htmlPreview === "original" ? "original" : "transparent");
  const hasVisualNode = Boolean(parsed.body?.querySelector("svg, img"));
  let hasOutsideText = false;
  if (hasVisualNode && parsed.body) {
    const checkText = (node: Node) => {
      if (hasOutsideText) return;
      if (node.nodeType === 3) {
        if ((node.textContent || "").trim()) hasOutsideText = true;
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      if (el.namespaceURI === SVG_NS || el.localName === "style") return;
      for (const child of Array.from(el.childNodes)) checkText(child);
    };
    checkText(parsed.body);
  }
  const visualShowcase = hasVisualNode && !hasOutsideText;

  const policy =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const head = parsed.head || (() => {
    const h = parsed.createElement("head");
    parsed.documentElement.prepend(h);
    return h;
  })();
  const charsetMeta = parsed.createElement("meta");
  charsetMeta.setAttribute("charset", "utf-8");
  const cspMeta = parsed.createElement("meta");
  cspMeta.setAttribute("http-equiv", "Content-Security-Policy");
  cspMeta.setAttribute("content", policy);
  const baseStyle = parsed.createElement("style");
  if (nonce) baseStyle.setAttribute("nonce", nonce);
  const defaultBg = previewMode === "original" ? (isDark ? "#1c1a17" : "#ffffff") : "transparent";
  baseStyle.textContent = isDark
    ? `:root{color-scheme:dark}html,body{background:${defaultBg};color:#e5dfd6}`
    : `:root{color-scheme:light}html,body{background:${defaultBg};color:#1c1917}`;
  head.prepend(charsetMeta, cspMeta, baseStyle);
  if (hoistedRules.length) {
    const styleEl = parsed.createElement("style");
    if (nonce) styleEl.setAttribute("nonce", nonce);
    styleEl.textContent = hoistedRules.join("");
    head.append(styleEl);
  }
  if (visualShowcase && previewMode !== "original") {
    const allCss = authorStyles.join("\n") + "\n" + hoistedRules.join("\n");
    const hasAuthorShadow = /(?:^|[;{\s])box-shadow\s*:/i.test(allCss);
    const shadowRule = hasAuthorShadow
      ? (isDark
        ? "body>svg,body>*>svg{box-shadow:0 8px 26px rgba(0,0,0,.38),0 0 0 .5px rgba(255,255,255,.09)!important}"
        : "body>svg,body>*>svg{box-shadow:0 4px 18px rgba(28,25,23,.09),0 0 0 .5px rgba(28,25,23,.06)!important}")
      : "";
    const framelessStyle = parsed.createElement("style");
    if (nonce) framelessStyle.setAttribute("nonce", nonce);
    framelessStyle.textContent = (isDark
      ? ":root{color-scheme:dark!important}html,body{background:transparent!important;background-image:none!important;color:#ebe6de;box-sizing:border-box}"
      : ":root{color-scheme:light!important}html,body{background:transparent!important;background-image:none!important;color:#1c1917;box-sizing:border-box}")
      + "body{padding:10px}body>svg,body>*>svg,body>img,body>*>img{max-width:100%!important;max-height:100%!important}"
      + shadowRule;
    head.append(framelessStyle);
    frame.dataset.frameless = "true";
  }
  frame.srcdoc = "<!doctype html>" + parsed.documentElement.outerHTML;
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
  async function showPdf(holder: HTMLElement, url: string, path: string) {
    const base = "/assets/pdfjs/";
    const loading = hint(t("Opening PDF…", "正在打开 PDF…", "正在開啟 PDF…"));
    holder.append(loading);
    const moduleUrl = base + "pdf.min.mjs";
    const pdf: typeof import("pdfjs-dist") = await import(moduleUrl);
    if (!loading.isConnected) return;
    pdf.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
    const task = pdf.getDocument({
      url,
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: 262144,
      useWasm: false,
      disableWorkerRendering: true,
      useSystemFonts: true,
      cMapUrl: new URL(base + "cmaps/", location.href).href,
      standardFontDataUrl: new URL(base + "standard_fonts/", location.href).href,
      maxImageSize: 32000000,
    });
    const stage = node("div", null, "desk-pdf");
    const position = node("input");
    position.type = "number";
    position.min = "1";
    position.setAttribute("aria-label", t("Page", "页码", "頁碼"));
    let page = 1;
    const prev = button(t("Previous", "上一页", "上一頁"), () => void show(page - 1));
    const next = button(t("Next", "下一页", "下一頁"), () => void show(page + 1));
    const total = hint("");
    const bar = line(prev, position, total, next);
    bar.classList.add("desk-pager");
    holder.append(stage);
    const observer = new MutationObserver(() => {
      if (stage.isConnected) return;
      observer.disconnect();
      void task.destroy().catch(() => {});
    });
    observer.observe(document.body, { subtree: true, childList: true });
    const file = await task.promise;
    if (!stage.isConnected) return;
    total.textContent = "/ " + file.numPages;
    position.max = String(file.numPages);
    position.onchange = () => void show(position.valueAsNumber);
    position.onkeydown = e => {
      if (e.key === "Enter") position.blur();
    };
    loading.replaceWith(bar);
    async function show(n: number) {
      if (position.disabled) return;
      if (!Number.isInteger(n) || n < 1 || n > file.numPages) {
        position.value = String(page);
        return;
      }
      prev.disabled = next.disabled = position.disabled = true;
      position.value = String(n);
      try {
        const item = await file.getPage(n);
        try {
          const { width, height } = item.getViewport({ scale: 1 });
          const viewport = item.getViewport({ scale: Math.min(1600 / width, 4096 / height) });
          const canvas = node("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          canvas.setAttribute("aria-label", path + " · " + n + " / " + file.numPages);
          await item.render({ canvas, viewport }).promise;
          stage.replaceChildren(canvas);
          stage.scrollTop = 0;
          page = n;
        } finally {
          item.cleanup();
        }
      } catch {
        stage.replaceChildren(hint(t("Cannot render this page", "此页无法显示", "此頁無法顯示")));
        page = n;
        position.value = String(n);
      } finally {
        position.disabled = false;
        prev.disabled = page === 1;
        next.disabled = page === file.numPages;
      }
    }
    await show(1);
  }
  function applyStyle(el: HTMLElement, style: OfficeStyle, slide = false) {
    if (style.bold) el.style.fontWeight = "700";
    if (style.italic) el.style.fontStyle = "italic";
    if (style.underline) el.style.textDecoration = "underline";
    if (style.color) el.style.color = style.color;
    if (style.fill) el.style.backgroundColor = style.fill;
    if (style.align) el.style.textAlign = style.align;
    if (style.size && style.size > 0)
      el.style.fontSize = slide
        ? Math.min(style.size / 7.2, 16) + "cqw"
        : Math.min(64, style.size) + "pt";
  }
  function typeset(body: HTMLElement, page: string, layout: OfficeLayout, slide: boolean) {
    const article = node("article", null, slide ? "desk-slide" : "desk-paper");
    const w = layout.width || 1, h = layout.height || 1;
    if (slide) article.style.aspectRatio = String(Math.max(.5, Math.min(3, w / h)));
    for (const shape of layout.shapes) {
      const box = node("div");
      if (slide) {
        box.className = "desk-shape " + (shape.placeholder || "");
        if (shape.fill) box.style.backgroundColor = shape.fill;
        if (shape.x !== undefined && shape.y !== undefined && shape.w && shape.h) {
          box.style.position = "absolute";
          box.style.left = shape.x / w * 100 + "%";
          box.style.top = shape.y / h * 100 + "%";
          box.style.width = shape.w / w * 100 + "%";
          box.style.height = shape.h / h * 100 + "%";
        }
      }
      let table: HTMLTableElement | undefined,
        row: HTMLTableRowElement | undefined,
        cell: HTMLTableCellElement | undefined;
      let previous: typeof shape.blocks[number] | undefined;
      for (const block of shape.blocks) {
        let parent: HTMLElement = box;
        if (block.table) {
          if (!table || previous?.table !== block.table) {
            table = node("table");
            box.append(table);
            row = undefined;
          }
          if (!row || block.row !== previous?.row) {
            row = table.insertRow();
            cell = undefined;
          }
          if (!cell || block.cell !== previous?.cell) cell = row.insertCell();
          parent = cell;
        }
        const p = node("p", block.bullet ? "•  " : null);
        previous = block;
        if (block.heading) {
          p.style.fontSize = Math.max(1, 2.1 - block.heading * .25) + "em";
          p.style.fontWeight = "650";
        }
        applyStyle(p, block, slide);
        for (const run of block.runs) {
          const span = node("span", page.slice(run.start, run.end));
          applyStyle(span, run, slide);
          p.append(span);
        }
        parent.append(p);
      }
      article.append(box);
    }
    body.append(article);
  }
  const numericCell = /^[+-]?(?:[$€£¥₩₹]\s*)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;
  const isNumeric = (value: string) => numericCell.test(value.trim());
  function styleSheet(table: HTMLTableElement, layout: OfficeLayout) {
    const aligned = new Set<HTMLTableCellElement>();
    for (const [r, c, style] of layout.cells || []) {
      const cell = table.rows[r]?.cells[c];
      if (!cell) continue;
      applyStyle(cell, style);
      if (style.align) aligned.add(cell);
      // A workbook may specify ink alone and rely on the paper underneath it.
      if (style.color && !style.fill) {
        cell.classList.add("desk-sheet-ink");
        cell.style.setProperty("--sheet-ink", style.color);
        cell.style.removeProperty("color");
      }
      if (style.fill && !style.color) {
        const hex = parseInt(style.fill.slice(1), 16);
        const brightness = (hex >> 16) * 299 + ((hex >> 8) & 255) * 587 + (hex & 255) * 114;
        cell.style.color = brightness < 128000 ? "#fff" : "#222";
      }
      if (style.display !== undefined) cell.textContent = style.display;
    }
    if (layout.columns) {
      const group = node("colgroup");
      const width = Array.from(table.rows).reduce((n, row) => Math.max(n, row.cells.length), 0);
      for (let i = 0; i < Math.min(layout.columns.length, width); i++) {
        const col = node("col");
        if (layout.columns[i]) col.style.width = layout.columns[i] + "ch";
        group.append(col);
      }
      table.prepend(group);
    }
    for (const [r, c, height, width] of layout.merges || []) {
      const anchor = table.rows[r]?.cells[c];
      if (!anchor || anchor.hidden || r + height > table.rows.length) continue;
      const covered: HTMLTableCellElement[] = [];
      for (let i = r; i < r + height; i++) {
        for (let j = c; j < c + width; j++) {
          const cell = table.rows[i].cells[j];
          if (cell && cell !== anchor) covered.push(cell);
        }
      }
      // Malformed merges must not obscure values or overlap existing spans.
      if (
        anchor.rowSpan > 1 || anchor.colSpan > 1
        || covered.some(cell =>
          cell.hidden || cell.textContent || cell.rowSpan > 1 || cell.colSpan > 1
        )
      ) continue;
      anchor.rowSpan = height;
      anchor.colSpan = width;
      for (const cell of covered) cell.hidden = true;
    }
    return aligned;
  }
  function alignTable(table: HTMLTableElement, aligned: Set<HTMLTableCellElement>) {
    const rows = Array.from(table.rows);
    if (rows.length < 2) return;
    let headerRow = 0;
    while (headerRow < rows.length - 1) {
      const visible = Array.from(rows[headerRow].cells).filter(cell => !cell.hidden);
      if (visible.length === 1 && visible[0].colSpan > 1) headerRow++;
      else break;
    }
    if (headerRow > 0 && headerRow < rows.length)
      rows[headerRow].classList.add("desk-table-subhead");
    if (headerRow >= rows.length - 1) return;
    const cols = rows.reduce((n, row) => Math.max(n, row.cells.length), 0);
    for (let c = 0; c < cols; c++) {
      let dataCount = 0;
      let allNumeric = true;
      for (let r = headerRow + 1; r < rows.length; r++) {
        const cell = rows[r].cells[c];
        if (!cell || cell.hidden || cell.colSpan > 1) continue;
        const text = cell.textContent?.trim() || "";
        if (!text) continue;
        dataCount++;
        if (!isNumeric(text)) {
          allNumeric = false;
          break;
        }
      }
      if (!dataCount || !allNumeric) continue;
      const head = rows[headerRow]?.cells[c];
      if (head && !head.hidden && head.colSpan === 1 && !aligned.has(head))
        head.classList.add("is-numeric");
      for (let r = headerRow + 1; r < rows.length; r++) {
        const cell = rows[r].cells[c];
        if (cell && !cell.hidden && cell.colSpan === 1 && !aligned.has(cell))
          cell.classList.add("is-numeric");
      }
    }
  }
  function drawDocument(
    holder: HTMLElement,
    path: string,
    result: FilePreview,
    modesHost?: HTMLElement,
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
    if (result.streamUrl && result.mime === "application/pdf") {
      holder.dataset.docKind = "pdf";
      void showPdf(holder, result.streamUrl, path).catch(() =>
        holder.replaceChildren(unavailable())
      );
      return;
    }
    if ((result.streamUrl || result.base64) && result.mime) {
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
      media.src = result.streamUrl || "data:" + mime + ";base64," + result.base64;
      holder.append(media);
      return;
    }
    if (result.redacted)
      holder.append(hint(t("Sensitive values masked", "敏感内容已隐藏", "敏感內容已隱藏")));
    if (result.pages?.length) {
      const pages = result.pages;
      const sheet = result.kind === "sheet";
      holder.dataset.docKind = result.kind || "document";
      const label = sheet ? t("Sheet", "工作表", "工作表") : t("Slide", "幻灯片", "投影片");
      const picker = node("div", null, "desk-sheet-picker");
      picker.append(
        hint(
          sheet
            ? (pages.length === 1 && result.labels?.[0] || label)
            : t("Preview", "预览", "預覽"),
        ),
      );
      const control = node("div", null, "desk-line desk-office-bar");
      control.append(picker);
      const modesSlot = sheet ? node("div", null, "desk-office-modes") : undefined;
      if (modesSlot) control.append(modesSlot);
      const body = node("div", null, "desk-office");
      function show(index: number) {
        body.replaceChildren();
        modesSlot?.replaceChildren();
        body.scrollTop = 0;
        const layout = result.layouts?.[index];
        if (sheet) {
          drawDocument(body, "table.tsv", {
            text: pages[index],
            layouts: result.layouts?.slice(index, index + 1),
          }, modesSlot);
        } else if (layout?.shapes.some(shape => shape.blocks.some(block => block.runs.length))) {
          typeset(body, pages[index], layout, result.kind === "slide");
        } else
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
        picker.append(select);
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
    if (markdown) holder.dataset.docKind = "markdown";
    else if (dataView?.rows) holder.dataset.docKind = "table";
    else if (visual) holder.dataset.docKind = "visual";
    else if (dataView?.formatted) holder.dataset.docKind = "data";
    if (!visual && !markdown && !dataView) return renderText(holder, path, text);
    const stage = node("div", null, "desk-visual");
    const view = button(previewLabel, () => draw(true));
    const source = button(sourceLabel, () => draw(false));
    const modes = line(view, source);
    modes.classList.add("desk-view-mode");
    const htmlVisual = visual && /\.html?$/i.test(path);
    let currentRender: boolean | undefined;
    function draw(render: boolean, force = false) {
      if (currentRender === render && !force) return;
      currentRender = render;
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
        const aligned = result.layouts?.[0]
          ? styleSheet(table, result.layouts[0])
          : new Set<HTMLTableCellElement>();
        alignTable(table, aligned);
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
    if (modesHost) {
      modesHost.replaceChildren(modes);
      holder.append(stage);
    } else {
      holder.append(modes, stage);
    }
    draw(true);
    if (htmlVisual && typeof MutationObserver !== "undefined" && document.documentElement) {
      const readState = () => {
        const dark = document.documentElement.dataset?.theme === "dark"
          || (document.documentElement.dataset?.theme !== "light"
            && typeof window !== "undefined"
            && typeof window.matchMedia === "function"
            && window.matchMedia("(prefers-color-scheme: dark)").matches);
        const backdrop = document.documentElement.dataset?.htmlPreview === "original"
          ? "original"
          : "transparent";
        return `${dark ? "d" : "l"}:${backdrop}`;
      };
      let lastState = readState();
      const onAppearanceChange = () => {
        if (!stage.isConnected) {
          appearanceObs.disconnect();
          media?.removeEventListener?.("change", onAppearanceChange);
          return;
        }
        const nextState = readState();
        if (nextState === lastState) return;
        lastState = nextState;
        if (currentRender) draw(true, true);
      };
      const appearanceObs = new MutationObserver(onAppearanceChange);
      appearanceObs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "data-html-preview"],
      });
      const media = typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
      media?.addEventListener?.("change", onAppearanceChange);
    }
  }
  return drawDocument;
}
