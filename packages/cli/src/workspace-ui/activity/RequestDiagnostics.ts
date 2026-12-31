interface RequestContext {
  files?: Array<{ path: string; mentioned: boolean; readOnly: boolean; excerpt: boolean }>;
  compacted: boolean;
  truncated: boolean;
}

/** Display only evidence recorded on the prepared request, never the current picker contents. */
export function requestDiagnostics(
  request: RequestContext | undefined,
  session: { inputTokens?: number; cacheReadTokens?: number },
  firstTextMs: number | undefined,
  t: (en: string, zh: string, tw: string) => string,
) {
  const rows = (request?.files ?? []).map(file => {
    const origin = file.mentioned
      ? t("Mentioned", "手动提及", "手動提及")
      : file.readOnly
      ? t("Reference", "只读引用", "唯讀引用")
      : "";
    const kind = file.excerpt
      ? t("Excerpt", "节选", "節選")
      : t("Metadata", "文件信息", "檔案資訊");
    return [file.path, [origin, kind].filter(Boolean).join(" · ")];
  });
  if (request?.compacted)
    rows.unshift([t("History", "历史消息", "歷史訊息"), t("Compacted", "已压缩", "已壓縮")]);
  if (request?.truncated)
    rows.push([
      t("Showing", "仅显示", "僅顯示"),
      t("First 24 files", "前 24 个文件", "前 24 個檔案"),
    ]);
  const { cacheReadTokens: hit = 0, inputTokens: total = 0 } = session;
  const rate = hit > 0 && total >= hit
    ? (hit / total).toLocaleString(undefined, { style: "percent", maximumFractionDigits: 1 })
    : "";
  const cache = hit > 0 ? [hit.toLocaleString(), rate].filter(Boolean).join(" · ") : "";
  const latency = firstTextMs === undefined || !Number.isFinite(firstTextMs) || firstTextMs < 0
    ? ""
    : firstTextMs < 1000
    ? firstTextMs.toLocaleString() + " ms"
    : (firstTextMs / 1000).toFixed(1) + " s";
  return { rows, cache, latency };
}

/** Reuse the activity panel’s definition-list layout for all runtime groups. */
export function renderRuntimeGroup(
  container: HTMLElement,
  rows: readonly (readonly [string, string | number | false | undefined])[],
) {
  container.replaceChildren();
  for (const [name, value] of rows) {
    if (!value) continue;
    const wrapper = document.createElement("div");
    wrapper.className = "runtime-item";
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = name;
    dd.textContent = String(value);
    wrapper.append(dt, dd);
    container.append(wrapper);
  }
  container.hidden = !container.childElementCount;
}
