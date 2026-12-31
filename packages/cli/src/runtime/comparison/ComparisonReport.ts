import { replacePrivateFileAtomically, resolveSafePath } from "@cobun-oven/shared";
import type { Result } from "./ModelComparison.js";

const escape = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll(
    '"',
    "&quot;",
  );

/** Write only escaped content and complete, reviewable text patches. Never execute a candidate. */
export function comparisonReport(
  root: string,
  id: string,
  models: string[],
  zh: boolean,
  edits = false,
) {
  const dir = resolveSafePath(root, ".cobun/comparisons/" + id);
  const file = (name: string) => resolveSafePath(root, dir + "/" + name);
  const cards = models.map(model => "<article><h2>" + escape(model) + "</h2>…</article>");
  const title = zh ? "比较方案" : "Compare proposals";
  const path = file("index.html");
  const save = (i: number, result: Result) => {
    replacePrivateFileAtomically(file(i + ".json"), JSON.stringify(result));
    const complete = result.status === "completed" && result.changes.length
      && result.changes.every(c => c.patch);
    if (complete)
      replacePrivateFileAtomically(file(i + ".patch"), result.changes.map(c => c.patch).join(""));
    const status = zh
      ? ({ completed: "已完成", failed: "失败", aborted: "已停止" })[result.status]
      : result.status;
    const cost = result.cost === undefined
      ? (zh ? "费用未知" : "Cost unavailable")
      : "$" + result.cost.toFixed(5);
    const verified = result.verification === "passed"
      ? (zh ? "验证通过" : "Verified")
      : (zh ? "未通过验证或未验证" : "Unverified");
    cards[i] = "<article><header>" + escape(status) + " · " + cost + "</header><h2>"
      + escape(result.model) + "</h2>"
      + (result.changes.length
        ? "<small>" + verified + "</small>"
        : edits
        ? "<small>" + (zh ? "未产生文件改动" : "No file changes") + "</small>"
        : "")
      + "<p>" + escape(result.text) + "</p>"
      + result.changes.map(c =>
        "<details><summary>" + escape(c.file) + "</summary><pre>"
        + escape(c.patch ?? (zh ? "此文件无法预览" : "Preview unavailable")) + "</pre></details>"
      ).join("")
      + (complete
        ? '<a download="candidate-' + (i + 1) + '.patch" href="' + i + '.patch">'
          + (zh ? "导出此方案的改动" : "Export this patch") + "</a>"
        : "")
      + "</article>";
    replacePrivateFileAtomically(
      path,
      `<!doctype html><html lang="${zh ? "zh" : "en"}"><meta charset=utf-8>
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'">
<meta name=viewport content="width=device-width,initial-scale=1"><title>CoBun · ${title}</title>
<style>:root{color-scheme:light dark;--edge:light-dark(#e5ded2,#46413c);--accent:light-dark(#216453,#80cbb3)}
body{margin:auto;padding:clamp(16px,4vw,64px);max-width:1400px;background:light-dark(#faf8f3,#1f1e1b);color:light-dark(#24221e,#f4f1ed);font:15px/1.6 system-ui}
header,a{font-size:13px;font-weight:600;color:var(--accent)}h1{font-size:28px;font-weight:550;margin:8px 0 20px}h2{font-size:18px;margin:10px 0 0}
main{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,335px),1fr))}
article{background:light-dark(white,#292825);padding:22px;border:1px solid var(--edge);border-radius:16px;min-width:0;overflow-wrap:anywhere}
p,pre{white-space:pre-wrap}details{border-top:1px solid var(--edge);padding:10px 0}summary{cursor:pointer}a{display:inline-block;padding:12px 0}summary:focus-visible,a:focus-visible{outline:2px solid var(--accent)}</style>
<header>CoBun</header><h1>${title}</h1><main>${cards.join("")}</main></html>`,
    );
  };
  return { path, save };
}
