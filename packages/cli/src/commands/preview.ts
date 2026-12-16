import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { AgentRunStore, agentRunRevision } from "@cobun-oven/session";
import { redactSecrets, replacePrivateFileAtomically, resolveSafePath } from "@cobun-oven/shared";

type Snapshot = ReturnType<WorktreeManager["previewIntegration"]>;

function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** Render a local report. Candidate content is never executable in the review document. */
export function previewDocument(
  snapshot: Snapshot,
  stage: number,
  locale = Intl.DateTimeFormat().resolvedOptions().locale,
): string {
  const zh = /^zh/i.test(locale);
  const trad = /^zh-(TW|HK|Hant)/i.test(locale);
  const t = (en: string, cn: string, tw: string) => zh ? trad ? tw : cn : en;
  const selectedLabel = t(" selected", " 个文件已选", " 個檔案已選");
  const nonce = randomBytes(16).toString("hex");
  const files = snapshot.changes.map(({ file, patch }, index) => {
    const encoded = patch ? Buffer.from(patch).toString("base64") : "";
    const lines = patch?.split("\n") ?? [];
    const firstHunk = lines.findIndex(line => line.startsWith("@@"));
    const body = firstHunk < 0 ? lines : lines.slice(firstHunk);
    const additions = body.filter(line => line.startsWith("+")).length;
    const removals = body.filter(line => line.startsWith("-")).length;
    const stats = patch && firstHunk >= 0
      ? "<small>+" + additions + " &nbsp; −" + removals + "</small>"
      : "";
    const rows = body.map(line => {
      const kind = line.startsWith("+") ? "add" : line.startsWith("-")
        ? "del"
        : line.startsWith("@@")
        ? "pos"
        : "";
      return '<span class="' + kind + '">' + escapeHtml(line) + "</span>";
    }).join("\n");
    return '<section><input type="checkbox" aria-label="' + t("Select ", "选择 ", "選擇 ")
      + escapeHtml(file)
      + '" data-patch="' + encoded + '"' + (patch ? "" : " disabled") + "><details"
      + (index === 0 ? " open" : "") + "><summary>" + escapeHtml(file) + stats
      + "</summary>"
      + (rows
        ? "<pre>" + rows + "</pre>"
        : "<p>" + t("Unavailable for export", "此文件无法导出", "此檔案無法匯出") + "</p>")
      + "</details></section>";
  }).join("");
  const page = snapshot.html === undefined
    ? ""
    : `<h2>${t("Candidate page", "页面预览", "頁面預覽")}</h2><p>${
      t(
        "Full stage · HTML and inline CSS · scripts and external resources disabled",
        "完整阶段快照 · 仅展示 HTML 和内联样式，脚本和外部资源已停用",
        "完整階段快照 · 僅顯示 HTML 和內嵌樣式，指令碼和外部資源已停用",
      )
    }</p>`
      + '<iframe title="Candidate page" sandbox="" referrerpolicy="no-referrer" srcdoc="'
      + escapeHtml(snapshot.html) + '"></iframe>';
  return `<!doctype html><html lang="${t("en", "zh-CN", "zh-TW")}"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:; frame-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoBun · ${t("Stage", "阶段", "階段")} ${stage}</title>
<style>
:root{color-scheme:light dark;--ink:light-dark(#27231f,#eeeae3);--sub:light-dark(#73695d,#bcb5a9);--line:light-dark(#e5dfd7,#423d38);--accent:light-dark(#276657,#82c6ab)}
body{margin:0 auto;padding:36px clamp(16px,5vw,64px);max-width:1020px;background:light-dark(#fbfaf7,#191817);color:var(--ink);font:15px/1.55 system-ui;accent-color:var(--accent)}
header,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{font-weight:600;color:var(--accent)}h1{font:500 clamp(28px,4vw,42px)/1.2 Georgia,serif;margin:35px 0 6px}
h2{margin:28px 0 0;font-size:17px}p,code{color:var(--sub);margin:6px 0 16px}
section{border-top:1px solid var(--line);display:flex;gap:12px;align-items:flex-start;padding:15px 0}
input{margin:4px 0;width:16px;height:16px;flex:none}details{min-width:0;flex:1}
small{float:right;margin-left:8px;color:var(--accent);font:13px ui-monospace,monospace}summary{cursor:pointer;overflow-wrap:anywhere;font-weight:550}
pre{font:13px/1.65 ui-monospace,monospace;overflow:auto;max-height:52vh;tab-size:2}
span{display:inline-block;min-width:100%}.add{background:#42b57222}.del{background:#e2726422}.pos{color:var(--accent)}
iframe{width:100%;height:clamp(230px,38vh,440px);background:white;border:1px solid var(--line);border-radius:12px;box-sizing:border-box}
footer{border-top:1px solid var(--line);padding:16px 0;position:sticky;bottom:0;background:light-dark(#fbfaf7,#191817)}
button{font:inherit;padding:8px 16px;border:none;color:white;background:#276657;border-radius:10px;cursor:pointer}
button:disabled{opacity:.45;cursor:default}
</style>
<header>CoBun &nbsp; / &nbsp; ${t("Stage", "阶段", "階段")} ${stage}<code>${
  snapshot.base.slice(0, 9)
} → ${snapshot.head.slice(0, 9)}</code></header>
<h1>${t("Review the changes", "审阅改动", "審閱變更")}</h1><p>${snapshot.changes.length}${
  t(
    " files · Final review pending · Original workspace untouched",
    " 个文件 · 等待最终审查 · 尚未合入原项目",
    " 個檔案 · 等待最終審查 · 尚未合併到原專案",
  )
}</p>
${page}<h2>${t("Changes since the baseline", "文件差异", "檔案差異")}</h2><p>${
  t(
    "Select whole files to export a Git patch. Review dependencies and run checks on the selected combination before applying it.",
    "勾选文件导出 Git 补丁，应用前请检查依赖并单独验证所选组合",
    "勾選檔案匯出 Git 修補檔，套用前請檢查相依性並單獨驗證所選組合",
  )
}</p>
${files}
<footer><output aria-live="polite">0${selectedLabel}</output><button disabled>${
  t("Export patch", "导出补丁", "匯出修補檔")
}</button></footer>
<script nonce="${nonce}">
const selected = () => Array.from(document.querySelectorAll('input:checked'));
const button = document.querySelector('button');
document.addEventListener('change', () => {
  const count = selected().length;
  button.disabled = !count;
  document.querySelector('output').textContent = count + '${selectedLabel}' + (count ? ' · ${
    t("Not verified", "尚未验证", "尚未驗證")
  }' : '');
});
button.onclick = () => {
  const parts = selected().map(item => Uint8Array.from(atob(item.dataset.patch), ch => ch.charCodeAt(0)));
  if (!parts.length) return;
  const url = URL.createObjectURL(new Blob(parts, {type:'application/octet-stream'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'CoBun-${snapshot.head.slice(0, 9)}.patch';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
</script></html>`;
}

/** Export a stage for review without claiming the mission, applying changes or starting a server. */
export function previewRun(
  ref: string,
  options: { cwd?: string; page?: string; checkPatch?: string; json?: boolean },
) {
  const cwd = options.cwd ?? process.cwd();
  try {
    const store = new AgentRunStore(cwd);
    const id = ref.startsWith("@") ? AgentRunStore.missionId(ref.slice(1)) : ref;
    const run = store.getRun(id);
    if (!run?.handoff || run.status === "running" || run.status === "completed")
      throw Error("Preview requires a paused stage.");
    const manager = new WorktreeManager(cwd);
    const assertUnchanged = () => {
      const current = store.getRun(id);
      if (!current || agentRunRevision(current) !== agentRunRevision(run))
        throw Error("The run changed while preparing this preview.");
    };
    if (options.checkPatch !== undefined) {
      if (options.page !== undefined) throw Error("Choose either --page or --check-patch.");
      const check = manager.checkPreviewPatch(run.handoff, options.checkPatch);
      assertUnchanged();
      console.log(
        options.json
          ? JSON.stringify({
            schemaVersion: 1,
            id,
            ...check,
            applies: true,
            applied: false,
            testsRun: false,
          })
          : "✔ Patch matches this stage and applies cleanly (" + check.files.length
            + " files). No changes applied or tests run.",
      );
      return 0;
    }
    const snapshot = manager.previewIntegration(run.handoff, options.page);
    const content = previewDocument(snapshot, run.handoff.completedStages);
    assertUnchanged();
    const path = resolveSafePath(cwd, ".cobun/preview-" + snapshot.head + ".html");
    replacePrivateFileAtomically(path, content);
    const url = pathToFileURL(path).href;
    console.log(
      options.json
        ? JSON.stringify({
          schemaVersion: 1,
          id,
          url,
          head: snapshot.head,
          stage: run.handoff.completedStages,
          files: snapshot.changes.map(change => ({
            file: change.file,
            exportable: !!change.patch,
          })),
        })
        : "✔ Local preview · final review pending\n" + url,
    );
    return 0;
  } catch (error: unknown) {
    const message = error instanceof Error && !("stderr" in error)
      ? redactSecrets(error.message)
      : "Cannot read the saved Git snapshot.";
    if (options.json) console.log(JSON.stringify({ schemaVersion: 1, error: message }));
    else console.error("✖ " + message);
    return 1;
  }
}
