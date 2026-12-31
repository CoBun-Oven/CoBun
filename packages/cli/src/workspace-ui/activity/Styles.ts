/** Dates, tool receipts and advanced runtime details in the Activity tab. */
export const WEB_UI_ACTIVITY_STYLES = String.raw`
#activityPanel:has(#toolHistory .tool-history-row) .activity-section:not(:has(.activity-row)),
#activityPanel .activity-section:not(:has(.activity-row)) :is(#clearActivity, #activityFilters) { display:none; }
#workbench .section-heading:has(#toolHistoryCount) { justify-content:flex-start; gap:8px; }
#workbench #toolHistoryCount { padding:0; background:none; color:var(--muted); font-size:11px; font-weight:400; }
#workbench .tool-history-list { padding:0; background:none; --row-height:36px; --row-inset:7px; }
#workbench .tool-history-date {
  display:flex;
  align-items:center;
  gap:10px;
  margin:14px 0 5px;
  font:500 11.5px/1.6 var(--font-sans, system-ui);
  color:var(--muted);
}
#workbench .tool-history-date::after { content:""; flex:1; height:1px; background:linear-gradient(90deg,var(--border-strong),var(--paper-edge)); }
#workbench .tool-history-row {
  margin-inline:calc(-1 * var(--row-inset));
  display:flow-root;
  position:relative;
  min-height:var(--row-height);
  white-space:nowrap;
  line-height:1.4;
}
#workbench .tool-history-row summary {
  display:grid;
  grid-template-columns:14px minmax(0, 1fr) auto 44px;
  padding-inline:var(--row-inset);
  gap:10px;
  align-items:center;
  min-height:var(--row-height);
  border-block:2px solid transparent;
  border-radius:8px;
  list-style:none;
  cursor:pointer;
}
#workbench :is(.tool-history-row, .desk-advanced) summary::-webkit-details-marker { display:none; }
#workbench .tool-history-row summary:hover { background:var(--nav-hover); background-clip:padding-box; }
#workbench .tool-history-row details[open] summary strong { font-weight:600; }
:root:not([data-input-mode="pointer"]) #workbench .tool-history-row summary:focus-visible { outline:1.5px solid light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 32%)); outline-offset:-2px; }
:root[data-input-mode="pointer"] #workbench .tool-history-row summary:focus-visible { outline:none; }
#workbench .tool-history-row dl {
  display:grid;
  grid-template-columns:auto minmax(0, 1fr);
  gap:5px 14px;
  margin:4px var(--row-inset) 10px calc(24px + var(--row-inset));
  padding:9px 12px;
  border-radius:10px;
  background:var(--desk-card);
  border:1px solid var(--desk-card-border);
  box-shadow:none;
  font-size:12px;
  line-height:1.5;
  white-space:normal;
}
#workbench .tool-history-row dt { color:var(--muted); }
#workbench .tool-history-row dd { margin:0; overflow-wrap:anywhere; color:var(--ink); font-variant-numeric:tabular-nums; }
#workbench .tool-history-row:not(:last-child)::before {
  content:"";
  position:absolute;
  inset-inline-start:calc(6.5px + var(--row-inset));
  top:calc(var(--row-height) / 2 + 9px);
  bottom:calc(9px - var(--row-height) / 2);
  width:1px;
  background:var(--border);
  pointer-events:none;
}
#workbench .tool-history-mark {
  display:grid;
  place-items:center;
  width:14px;
  height:14px;
  border-radius:50%;
  background:color-mix(in srgb,currentColor 9%,transparent);
  box-shadow:0 0 0 1.5px color-mix(in srgb,currentColor 9%,transparent);
  color:var(--accent);
  line-height:1;
  font-size:13px;
  font-weight:650;
}
#workbench .tool-history-row.is-success .tool-history-mark { font-size:11px; }
#workbench .tool-history-row.is-pending :is(.tool-history-mark, small) { color:var(--accent-strong); }
#workbench .tool-history-row.is-pending .tool-history-mark { font-size:8px; }
#workbench .tool-history-row.is-failed :is(.tool-history-mark, small) { color:var(--desk-danger-ink); }
#workbench .tool-history-row.is-denied :is(.tool-history-mark, small) { color:var(--desk-warning-ink); }
#workbench .tool-history-row strong {
  overflow:hidden;
  text-overflow:ellipsis;
  font:500 12.5px/1.4 var(--font-sans, system-ui);
  color:var(--ink-strong);
}
#workbench .tool-history-row strong:has(span) { display:flex; align-items:baseline; }
#workbench .tool-history-row strong span {
  display:flex;
  min-width:0;
  margin-inline-start:8px;
  overflow:hidden;
  color:var(--muted);
  font-size:11.5px;
  font-weight:400;
}
#workbench .tool-history-row bdi { min-width:0; overflow:hidden; text-overflow:ellipsis; }
#workbench .tool-history-row :is(small,time) { font-variant-numeric:tabular-nums; color:var(--muted); font-size:11.5px; }
#workbench .tool-history-row small { line-height:16px; }
#workbench .tool-history-row:is(.is-denied, .is-failed) small { font-weight:550; }
#workbench .tool-history-row time { text-align:end; min-width:0; }
#workbench .desk-advanced{padding:0;border:1px solid var(--desk-card-border);border-radius:14px;background:var(--desk-card);overflow:hidden}
#workbench .desk-advanced>summary{display:flex;align-items:center;gap:9px;list-style:none;min-height:40px;padding:8px 11px 8px 12px;color:var(--ink);font-size:12.5px;font-weight:550;line-height:1.4;margin:0;transition:background-color 140ms ease,color 140ms ease}
#workbench .desk-advanced>summary:hover{background:light-dark(rgb(28 25 23 / 2.8%),rgb(255 248 238 / 4%));color:var(--ink-strong)}
#workbench .desk-advanced>summary:hover .desk-disclosure-chevron{background:light-dark(rgb(28 25 23 / 5%),rgb(255 248 238 / 8%));color:var(--ink-strong)}
#workbench .desk-advanced[open]>summary{border-bottom:1px solid color-mix(in srgb,var(--border) 68%,transparent);color:var(--ink-strong)}
#workbench .desk-advanced[open]>summary .desk-disclosure-icon{color:var(--accent-strong);background:light-dark(rgb(47 107 95 / 10%),rgb(122 179 167 / 16%))}
#workbench .desk-advanced[open]>summary .desk-disclosure-chevron{transform:rotate(90deg);color:var(--ink-strong)}
#workbench .desk-advanced>summary .desk-disclosure-chevron{margin-inline-start:auto}
:root:not([data-input-mode="pointer"]) #workbench .desk-advanced summary:focus-visible{outline:1.5px solid light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 32%));outline-offset:-2px}
:root[data-input-mode="pointer"] #workbench .desk-advanced summary:focus-visible{outline:none}
#workbench .desk-advanced>.detail-section{padding:10px 14px;border-top:1px solid color-mix(in srgb,var(--border) 62%,transparent)}
#workbench .desk-advanced>.detail-section:has(>.runtime-grid[hidden]){display:none}
#workbench .desk-advanced>.detail-section:has(#runtime){border-top:0}
#workbench .desk-advanced>.cache-section{margin:8px 14px 10px;padding:0 11px;border:1px solid color-mix(in srgb,var(--border) 68%,transparent);border-radius:10px;background:var(--desk-paper)}
#workbench .desk-advanced>.cache-section+.cache-section{margin-top:6px}
#workbench .desk-advanced .cache-section summary{display:flex;align-items:center;gap:8px;list-style:none;min-height:34px;color:var(--sidebar-muted);letter-spacing:normal;text-transform:none;font-size:12px;font-weight:500;transition:color 140ms ease}
#workbench .desk-advanced .cache-section summary:hover{color:var(--ink-strong)}
#workbench .desk-advanced .cache-section summary .ui-icon{flex:none;margin-inline-start:auto;width:14px;height:14px;transition:transform 160ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1))}
#workbench .desk-advanced .cache-section[open]>summary .ui-icon{transform:rotate(90deg)}
#workbench .cache-section summary::after{content:none}
#workbench #cacheSummary{font:400 11px var(--font-sans,system-ui);color:var(--muted);font-variant-numeric:tabular-nums}
#workbench .cache-section pre{margin:4px 0 10px;overflow-wrap:anywhere}
#workbench .desk-advanced .section-heading>span{padding:0;background:none;font:400 11px var(--font-sans,system-ui);color:var(--muted);font-variant-numeric:tabular-nums}
#workbench .desk-advanced .runtime-item{border:0;padding:6px 0;line-height:1.55}
#workbench .desk-advanced .runtime-item + .runtime-item{border-top:1px solid color-mix(in srgb,var(--border) 48%,transparent)}
#workbench .desk-advanced .runtime-item dt{white-space:normal;max-width:45%;overflow-wrap:anywhere}
#workbench .desk-advanced .runtime-item dd{font-family:var(--font-sans,system-ui);white-space:normal;overflow-wrap:anywhere;font-size:12px;font-weight:500}
#workbench #requestFiles .runtime-item{align-items:center}
#workbench #requestFiles .runtime-item dt{max-width:58%;color:var(--ink);font-size:11.5px;font-weight:450}
#workbench #requestFiles .runtime-item dd{flex:0 1 auto;padding:1.5px 8px;border-radius:999px;background:light-dark(rgb(0 0 0 / 4.2%),rgb(255 255 255 / 7%));color:var(--muted);font-size:11px;font-weight:500}
#workbench .desk-advanced .section-heading h3{color:var(--accent-strong)}
#workbench .desk-advanced .workbench-diagnostics-section{padding:10px 14px 12px}
@media(prefers-reduced-motion:no-preference){#workbench .desk-advanced[open]>:not(summary){animation:desk-disclosure-fade 160ms ease-out}}

@media (pointer:coarse) {
  #workbench .tool-history-list { --row-height:42px; }
  #workbench .desk-advanced>summary { min-height:44px; }
  #workbench .desk-advanced .cache-section summary { min-height:40px; }
}
`;
