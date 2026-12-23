/** A contained desktop workbench: chat and a resizable project-preview dock. */
export const WEB_UI_BROWSER_PREVIEW_STYLES = String.raw`
.workspace-view.is-preview-focus .browser-preview-divider { display: none; }
.safari-workspace { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; color: var(--ink); }
.browser-navigation { display: flex; flex: none; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--surface); }
.browser-launch { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 10px; padding: 6px 12px; border-bottom: 1px solid var(--border); }
.browser-launch .secondary-button { font-size: 12px; }
.browser-launch small { color: var(--muted); font-size: 12px; line-height: 1.4; }
.browser-history, .browser-address, .browser-footer div { display: flex; align-items: center; }
.browser-history { gap: 2px; }
.browser-tool, .browser-address button, .browser-footer button { display: inline-flex; justify-content: center; align-items: center; gap: 5px; min-height: 32px; border: 0; border-radius: 6px; background: transparent; font: inherit; color: var(--muted); cursor: pointer; }
.browser-tool { width: 32px; padding: 0; }
.browser-tool:disabled { opacity: .35; cursor: default; }
.browser-tool:enabled:hover, .browser-footer button:hover { background: var(--surface-raised); color: var(--ink); }
.browser-address { min-width: 0; flex: 1; gap: 2px; border: 1px solid var(--border-strong); border-radius: 9px; background: var(--surface-raised); }
.browser-address:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
.browser-address input { flex: 1; min-width: 0; height: 34px; background: transparent; border: 0; padding: 0 9px; font: inherit; font-size: 13px; color: var(--ink); outline: none; }
.browser-address button { padding: 0 9px; color: var(--accent-strong); font-size: 12px; font-weight: 600; }
.browser-address button:hover { background: var(--accent-soft); }
.browser-external-button { display: inline-flex; justify-content: center; align-items: center; flex: 0 0 auto; width: 26px; height: 26px; border-radius: 6px; color: var(--muted); text-decoration: none; cursor: pointer; }
.browser-external-button:hover { background: var(--surface); color: var(--ink); }
.browser-external-button[hidden] { display: none; }
.browser-external-button .ui-icon { width: 13px; height: 13px; }
.browser-address .browser-inline-tool { width: 26px; min-height: 26px; height: 26px; padding: 0; border-radius: 6px; color: var(--muted); background: transparent; flex: 0 0 auto; }
.browser-address .browser-inline-tool .ui-icon { width: 13px; height: 13px; }
.browser-address .browser-inline-tool:disabled { opacity: .35; cursor: default; }
.browser-address .browser-inline-tool:enabled:hover { background: var(--surface); color: var(--ink); }
.browser-start { flex: 1; display: grid; padding: 24px; overflow: auto; }
.browser-intro { margin: auto; width: min(100%, 340px); text-align: center; }
.browser-hero-search, .browser-bookmark-bar, .browser-oven-stage { display: none; }
.browser-split-stage { display: inline-flex; align-items: center; justify-content: center; }
.browser-slate-svg, .browser-oven-svg { display: block; overflow: visible; }
@media (min-width: 760px) {
  .workspace-view.is-preview-focus .browser-split-stage { display: none; }
  .workspace-view.is-preview-focus .browser-oven-stage { display: inline-flex; align-items: center; justify-content: center; }
  .workspace-view.is-preview-focus .browser-intro { width: min(100%, 600px); }
  .workspace-view.is-preview-focus .safari-workspace:has(#browserStart:not([hidden])) .browser-navigation { justify-content: space-between; }
  .workspace-view.is-preview-focus .safari-workspace:has(#browserStart:not([hidden])) .browser-address { display: none; }
  .workspace-view.is-preview-focus .browser-hero-search { display: flex; align-items: center; gap: 8px; width: min(100%, 520px); margin: 8px auto 0; }
  .workspace-view.is-preview-focus .browser-bookmark-bar { display: flex; flex-direction: column; align-items: center; margin-top: 12px; }
  .workspace-view.is-preview-focus .browser-shortcuts { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; width: min(100%, 560px); max-width: none; margin-top: 14px; }
}
.browser-hero-search input { flex: 1; min-width: 0; border: 0; background: transparent; outline: none; font: inherit; color: var(--ink); }
.browser-add-bookmark-form[hidden], .browser-add-bookmark-trigger[hidden], .browser-shortcuts[hidden], .browser-ports-empty[hidden] { display: none; }
.browser-ports-empty { margin: 12px auto 0; font-size: 12px; color: var(--faint); }
.browser-shortcuts { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin: 14px auto 0; width: min(100%, 340px); max-width: none; }
.browser-shortcut { position: relative; display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 0 13px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface-raised); color: var(--ink); font: inherit; font-size: 12px; cursor: pointer; }
.browser-shortcut-glyph { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 999px; font-size: 10.5px; font-weight: 650; flex: none; }
.browser-shortcut-copy { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; flex: 1; }
.browser-shortcut-tag { font-size: 10.5px; color: var(--muted); }
.browser-shortcut-tag:empty { display: none; }
.browser-intro h2 { margin: 10px 0 6px; font-size: 20px; line-height: 1.3; }
.browser-intro p, .browser-error, .browser-footer { font-size: 13px; line-height: 1.5; }
.browser-intro p { margin: 0; color: var(--muted); }
.browser-intro details { margin-top: 18px; font-size: 12px; }
.browser-intro summary { cursor: pointer; color: var(--accent-strong); }
.browser-intro details p { margin: 10px 0; }
.browser-intro code { overflow-wrap: anywhere; }
.browser-error { margin: 0; padding: 7px 14px; color: var(--danger, #a52d31); }
.browser-viewport { position: relative; flex: 1; min-height: 0; }
.browser-viewport iframe { display: block; width: 100%; height: 100%; background: var(--surface); border: 0; }
.browser-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px 12px; padding: 6px 12px; border-top: 1px solid var(--border); color: var(--muted); font-size: 12px; }
.browser-footer p { margin: 0; }
.browser-footer a { display: inline-flex; align-items: center; gap: 3px; color: var(--accent-strong); text-underline-offset: 2px; }
.browser-footer a .ui-icon { width: 13px; height: 13px; }
.browser-footer button { padding: 0 6px; }
.browser-footer button .ui-icon { width: 14px; height: 14px; }

/* Miniature embedded document thumbnail mode inside 2D Artboard / Album tiles */
.output-board.is-overview .output-pane:not(.is-media) .desk-document :is(.desk-office-bar, .desk-view-mode, .desk-pager) { display: none; }
.output-board.is-overview .output-pane:not(.is-media) .desk-document .desk-office { margin-top: 0; overflow: hidden; }
.output-board.is-overview .output-pane:not(.is-media) .desk-document .desk-table { border: 0; border-radius: 0; box-shadow: none; max-height: none; overflow: hidden; }
.output-board.is-overview .output-pane:not(.is-media) .desk-document .desk-table table { font-size: 10px; line-height: 1.35; }
.output-board.is-overview .output-pane:not(.is-media) .desk-document .desk-table :is(th, td) { min-width: 0; padding: 4px 7px; }
.output-board.is-overview .output-pane:not(.is-media) .desk-document .desk-markdown,
.output-board.is-overview .output-pane:not(.is-media) .desk-document .desk-prose { border: 0; border-radius: 0; box-shadow: none; padding: 8px 10px; font-size: 10.5px; line-height: 1.45; }
.output-board.is-overview .output-pane:not(.is-media) .desk-document .desk-pdf { margin-top: 0; overflow: hidden; }

/* Full local document preview editorial refinements */
.desk-browser-document .desk-markdown { max-width: 68ch; padding: 18px 20px; line-height: 1.78; font-size: 13.5px; }
.desk-browser-document .desk-markdown :is(h1, h2, h3) { color: var(--ink-strong); letter-spacing: -0.015em; margin: 1.15em 0 0.45em; }
.desk-browser-document .desk-markdown :is(h1, h2, h3):first-child { margin-top: 0; }
.desk-browser-document .desk-markdown p { margin: 0.65em 0; }
.desk-browser-document .desk-markdown code:not(pre code) { padding: 1.5px 5px; border-radius: 5px; background: var(--surface-subtle); border: 1px solid color-mix(in srgb, var(--border) 75%, transparent); font: 12px/1.4 var(--font-mono); }
.desk-browser-document .desk-table tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--surface-subtle) 42%, transparent); }
.desk-browser-document .desk-table tbody tr:hover td { background: var(--surface-hover); }
.desk-browser-document .desk-pager { padding: 4px 6px; gap: 2px; border-radius: var(--ui-radius-pill, 999px); width: fit-content; margin: 0 auto; background: color-mix(in srgb, var(--desk-card, var(--surface-raised)) 90%, transparent); border: 1px solid var(--desk-card-border, var(--border)); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); box-shadow: var(--desk-card-shadow, 0 2px 8px color-mix(in srgb, #000 5%, transparent)), var(--ui-specular, inset 0 1px 0 rgba(255, 255, 255, .6)); }

@media (max-width: 540px) {
  .browser-navigation { gap: 4px; padding: 6px; }
  .browser-footer { padding: 4px 8px; }
}
`;
