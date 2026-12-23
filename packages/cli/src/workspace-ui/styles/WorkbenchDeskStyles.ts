/** Compact inspector chrome and flat secondary surfaces, sharing the sidebar palette. */
export const WEB_UI_WORKBENCH_DESK_STYLES = String.raw`
#workbench {background:var(--sidebar);color:var(--sidebar-ink);container-type:inline-size}
#workbench [hidden]{display:none!important}
#workbench .workbench-header{padding:0 12px;gap:4px}
#workbench .workbench-tabs{flex:1;gap:2px;overflow:visible;padding:0;background:none;border:0;box-shadow:none}
#workbench .workbench-tabs .inspector-tab{box-sizing:border-box;position:relative;flex:0 1 32px;min-width:24px;justify-content:center;padding:0;height:30px;border:0;border-radius:9px;box-shadow:none;color:var(--sidebar-muted);background:none}
#workbench .workbench-tabs .ui-icon{width:18px;height:18px;stroke-width:1.8;flex:none}
#workbench .workbench-tabs :is(#filesTab,#terminalTab,#browserTab) .ui-icon{width:20px;height:20px}
@media(prefers-reduced-motion:no-preference){
 #workbench .workbench-tabs .inspector-tab:active .ui-icon{scale:.82}
}
#workbench .workbench-tabs button:hover{background:var(--surface-hover)}
#workbench .workbench-tabs .is-active{background:var(--sidebar-active);color:var(--ink-strong);box-shadow:0 1px 3px var(--border)}
#workbench .workbench-tabs button:not(.is-active):not(:active):hover::before{position:absolute;content:attr(data-hint);animation:desk-hint .15s .42s backwards;z-index:8;inset:auto auto -32px 0;font-size:11px;font-weight:500;background:var(--ink-strong);color:var(--canvas);padding:4px 9px;white-space:nowrap;border-radius:7px;box-shadow:0 6px 16px rgba(28,22,16,.18);pointer-events:none}
/* The native rail owns module selection. Keep the tablist reachable by keyboard. */
.app-shell.has-desk-rail #tasksButton,#workbench.has-desk-rail .workbench-header>.icon-button{display:none}
#workbench.has-desk-rail .workbench-header{position:absolute;inset:0 0 auto;z-index:5;background:var(--sidebar)}
#workbench.has-desk-rail .workbench-header:not(:has(:focus-visible)){width:1px;height:1px;min-height:0;clip-path:inset(50%);overflow:hidden;padding:0}
/* The first visible row shares the chat title bar's baseline, even with an inset body. */
#workbench.has-desk-rail{--desk-inset:20px}
#workbench.has-desk-rail :is(.inspector-content:has(>.desk-bar),#changesPanel:has(>#approvalDiffDetail[hidden]),.desk-browser-document,#artifactsPanel:has(>.desk-heading:first-child)){padding-top:0}
#workbench.has-desk-rail :is(.desk-bar,.workbench-run>.inspector-tabs,.desk-browser-document>.desk-line:first-child,#approvalDiffDetail[hidden]+.changes-summary-section>.section-heading,#artifactsPanel>.desk-heading:first-child){
  flex:none;order:-1;position:sticky;top:0;z-index:2;display:flex;align-items:center;box-sizing:border-box;
  min-height:var(--workspace-header-height,52px);padding-block:6px;border-bottom:1px solid var(--desk-header-edge,var(--border));background:var(--sidebar)
}
#workbench.has-desk-rail :is(.desk-bar,.desk-browser-document>.desk-line:first-child,#approvalDiffDetail[hidden]+.changes-summary-section>.section-heading,#artifactsPanel>.desk-heading:first-child){
  margin-inline:calc(-1 * var(--desk-inset));padding-inline:var(--desk-inset);margin-top:0
}
#workbench.has-desk-rail .desk-browser-document{--desk-inset:16px}
#workbench.has-desk-rail :is(.browser-tab-bar,.browser-tab-bar[hidden]+.browser-navigation){
  box-sizing:border-box;min-height:var(--workspace-header-height,52px)
}
#workbench.has-desk-rail .desk-bar .desk-search{font-size:12px;padding-block:5px;min-height:30px;height:30px}
#workbench.has-desk-rail .workbench-run>.inspector-tabs{align-items:center}
#workbench.has-desk-rail .changes-summary-section:first-child,#workbench.has-desk-rail #approvalDiffDetail[hidden]+.changes-summary-section{padding-top:0;border-top:0}
@media(min-width:901px){
  :is(.sidebar-collapsed,.sidebar-workbench-collapsed) .is-preview-focus #workbench.has-desk-rail{padding-top:34px}
}
#workbench .workbench-tab-dot{position:absolute;right:3px;top:3px;width:5px;height:5px}
#workbench #changesTabCount{display:none}
#workbench #changesTabCount.is-nonzero{display:block;position:absolute;bottom:0;right:-3px;min-width:13px;height:13px;padding:0 2px;font-size:9px;line-height:13px;border-radius:6px}
#workbench .inspector-content:not([hidden]){padding:15px 20px 24px;gap:14px;min-height:0;overflow:auto;overscroll-behavior:contain}
#workbench .inspector-content>*{flex-shrink:0;min-width:0}
#workbench .tab-panel:not([hidden]){gap:16px}
#workbench .detail-section,#workbench .task-overview-card,#workbench .task-action-card,#workbench .task-overview-stats>div,#workbench .review-row,#workbench .review-preset-grid button{background:transparent;border:0;box-shadow:none;border-radius:0;padding:0}
#workbench :is(.detail-section,.task-actions,.desk-advanced){padding-block:12px 4px;border-top:1px solid var(--border)}
#workbench .detail-section:first-child{border:0;padding-top:0}
#workbench :is(.workbench-run,#runContent,.tab-panel,.task-overview,.task-action-card>span){min-width:0}
#workbench .task-overview{min-height:0}
#workbench .task-overview-card{background:var(--canvas);padding:15px;border-radius:14px}
#workbench .task-overview-stats progress{flex:1 0 100%;height:5px;appearance:none;border:none;border-radius:6px;overflow:hidden;accent-color:var(--accent)}
#workbench .task-overview-stats progress::-webkit-progress-bar{background:var(--border)}
#workbench .task-overview-stats progress::-webkit-progress-value{background:var(--accent);border-radius:6px}
#workbench .task-overview-title{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:8px}
#workbench .task-overview-title strong{grid-column:1/-1;color:var(--ink-strong);font-size:16px;line-height:1.5;white-space:normal;overflow-wrap:anywhere}
#workbench .task-overview-status{display:flex;align-items:center;gap:6px;padding:0;background:none;color:var(--accent);font-size:12px;font-weight:500}
#workbench .task-overview-status::before{content:"";border-radius:50%;width:6px;height:6px;background:currentColor}
#workbench .desk-model{justify-self:end;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;max-width:100%;color:var(--muted);font-size:11px}
#workbench .task-overview-stats{display:grid;grid-template-columns:1fr;gap:6px}
#workbench .task-overview-stats>div{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
#workbench .task-overview-stats :is(dd,dt,small){font-size:11.5px;margin:0}
#workbench .task-overview-stats small{margin-left:auto}
#workbench .workbench-run>.inspector-tabs{padding:5px 20px 0;gap:3px;border:0;background:none}
#workbench .workbench-run>.inspector-tabs button{height:30px;background:none;box-shadow:none;padding:0 12px;border-radius:9px;font-weight:500;color:var(--muted)}
#workbench .workbench-run>.inspector-tabs .is-active{background:var(--surface-raised);color:var(--accent-strong);font-weight:650}
#workbench .task-action-grid{display:flex;flex-direction:column;gap:7px}
#workbench .task-action-card{width:100%;margin:0;white-space:normal;overflow-wrap:anywhere;background:var(--sidebar-active);padding:12px;display:flex;align-items:center;gap:10px;border-radius:9px;text-align:left;color:var(--ink)}
#workbench .task-action-card::after{content:"↗";color:var(--faint);margin-left:auto}
#workbench .task-action-icon{padding:0;flex:none;width:30px;height:30px;border-radius:9px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--accent)}
#workbench .task-action-card strong{font-size:12.5px;color:var(--ink-strong)}
#workbench .task-action-card small{color:var(--muted);font-size:11.5px;line-height:1.6}
#workbench .task-action-card:not(:disabled):hover,#workbench .review-preset-grid button:hover,.desk-button:hover,.desk-tasks button:hover,.desk-button[aria-pressed=true]{background:var(--surface-hover)}
#workbench .review-preset-grid{display:flex;margin:0;gap:6px;flex-wrap:wrap}
#workbench .review-preset-grid button:first-child{background:var(--accent);color:var(--canvas)}
#workbench .review-preset-grid button:first-child:hover{background:var(--accent-strong)}
#workbench .review-preset-grid button{padding:6px 10px;border-radius:8px;background:var(--sidebar-active);border:1px solid var(--border);color:var(--ink);font-size:12px}
#workbench .detail-section:has(:is(#agentRunList,#planReview,#toolHistory)>.review-empty:only-child){display:none}
#workbench #planReview{display:grid;gap:0}
#workbench #planReview .review-row{position:relative;padding:9px 0;font-size:12px}
#planReview .review-row:not(:last-child)::before{content:"";position:absolute;top:25px;left:7px;height:calc(100% - 14px);width:1px;background:var(--border-strong)}
#planReview .review-marker{line-height:1;display:grid;place-items:center;width:15px;height:15px;border-radius:50%;color:var(--faint)}
#planReview .is-completed .review-marker{background:var(--accent);color:var(--canvas);font-size:10px}
#planReview .is-in_progress .review-marker{font-size:0;border:1px solid var(--accent)}
#planReview .is-in_progress .review-marker::after{content:"";width:7px;height:7px;border-radius:50%;background:var(--accent)}
#planReview .review-text{white-space:normal;overflow-wrap:anywhere}
#workbench :is(.section-heading h3,.desk-heading,#verificationTab,.desk-advanced>summary){color:var(--sidebar-muted);font-size:12px;font-weight:600;line-height:1.65;margin:0}
#workbench summary{cursor:pointer}
#verificationCount{float:right;color:var(--muted)}
#verificationPanel{margin-top:10px}
.desk-surface,.desk-menu{font-size:12.5px;line-height:1.6;overflow-wrap:anywhere}
.desk-line,.desk-tasks{display:flex;align-items:center;gap:6px;justify-content:space-between;min-width:0}
.desk-line>*,.desk-button>*{min-width:0}
.desk-line small,.desk-surface small,.desk-hint{color:var(--muted);font-size:11.5px}
.desk-button,.desk-tasks button{display:inline-flex;align-items:center;gap:7px;min-height:30px;min-width:0;border:none;background:none;border-radius:8px;color:var(--ink);font:inherit;padding:5px 7px;text-align:left;cursor:pointer}
.desk-button>.ui-icon,.desk-tasks .ui-icon{width:15px;height:15px;flex:none;color:var(--muted)}
.desk-button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk-button small{margin-left:auto;flex:none;color:var(--accent)}
.desk-context-row>.desk-button:first-child{flex:1}
#workbench #contextPanel{gap:8px}
#contextPanel>.desk-line:has(>.desk-heading){margin-top:8px}
#contextPanel>.desk-line:has(>.desk-heading) button{background:var(--sidebar-active);font-size:12px}
#contextPanel>.desk-line:has(>.desk-heading) button:hover{background:var(--surface-hover)}
#contextPanel>.desk-heading{margin-top:14px}
#contextPanel>p{margin:0}
#contextPanel>p:not(.desk-hint){padding:10px 12px;border-radius:10px;background:var(--sidebar-active)}
#contextPanel .desk-context-row{gap:2px}
.desk-format{flex:none;display:grid;place-items:center;width:34px;min-height:21px;border-radius:6px;font:600 10px var(--font-mono);letter-spacing:-.2px;color:var(--muted);background:color-mix(in srgb,currentColor 9%,transparent)}
.desk-format[data-kind=warm]{color:color-mix(in srgb,#df572f 76%,var(--ink))}
.desk-format[data-kind=media]{color:color-mix(in srgb,#9355cb 74%,var(--ink))}
.desk-format[data-kind=cool]{color:color-mix(in srgb,#3486de 76%,var(--ink))}
.desk-format[data-kind=green]{color:var(--accent-strong)}
.desk-tree .desk-file{min-height:36px;gap:10px}
.desk-tree .desk-file[aria-expanded]{font-weight:550}
.desk-tree .desk-file>.ui-icon{width:18px;height:18px;margin-inline:8px;color:var(--accent)}
.desk-path{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:var(--muted)}
.desk-tree .desk-file small{font-size:11px}
#filesPanel>.desk-line:has(>.desk-heading){padding-inline:6px;margin-bottom:-8px}
.desk-surface .desk-icon{flex:none;gap:0;padding:5px;width:28px;min-height:28px;justify-content:center}
.desk-surface .desk-icon span{display:none}
.desk-context-row .desk-icon[aria-pressed=true] .ui-icon{color:var(--accent)}
.desk-line .desk-button:last-child{flex-shrink:0}
.desk-tree .desk-file,.desk-menu .desk-button{width:100%}
.desk-search{background:var(--sidebar-active);border:1px solid var(--border);border-radius:9px;color:inherit;flex:1;padding:7px 10px;font:inherit}
.desk-menu{position:fixed;z-index:500;padding:5px;background:var(--surface-raised);box-shadow:var(--shadow-md);border-radius:11px;border:1px solid var(--border);min-width:162px}
.desk-tasks{justify-content:start;font-size:12px;margin-bottom:6px}
.desk-surface progress{width:100%;accent-color:var(--accent);height:6px}
#workbench .desk-surface .code-block{--code:var(--sidebar);--code-ink:var(--sidebar-ink);border:0;box-shadow:none;border-radius:0;background:var(--code)}
.desk-surface .code-header{background:none;padding:0;border-bottom:1px solid var(--sidebar-border)}
.desk-surface .code-lines{padding-block:10px}
.desk-surface .code-block.is-shell .code-line{padding-left:0}
.desk-document img{display:block;max-width:100%;max-height:60vh;margin:auto;object-fit:contain}
.desk-document,.desk-document .code-block,.desk-surface details{min-width:0;max-width:100%}
.desk-surface pre,.desk-source,.desk-markdown{white-space:pre-wrap;user-select:text;-webkit-user-select:text;overflow:auto;max-width:100%}
.desk-surface p{margin:0}
.desk-markdown{font-size:13px;line-height:1.75;white-space:normal}
.desk-markdown :is(h1,h2,h3){font-size:1.15em;margin:12px 0 5px}
#workbench #terminalPanel{--desk-inset:16px;gap:14px;padding:8px var(--desk-inset) 16px;background:var(--canvas)}
#workbench.has-desk-rail #terminalPanel{padding-top:0}
#workbench #terminalPanel #shellActions{background:var(--canvas)}
.desk-prompt{display:flex;align-items:center;color:var(--muted)}
.desk-prompt .ui-icon{width:16px;height:16px}
#shellActions .desk-shell-tabs:has(.desk-prompt){gap:8px;overflow:hidden}
#shellActions .desk-shell-tabs:has(.desk-prompt)+button{color:var(--accent-strong);font-size:12px;font-weight:550;gap:4px}
#shellActions .desk-shell-tabs:has(.desk-prompt)+button:hover{background:var(--surface-hover)}
#shellActions .desk-shell-tabs:has(.desk-prompt)+button .ui-icon{color:inherit}
#workbench #shellActions .desk-heading{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ink-strong);font-size:13px}
#shellActions .desk-shell-tab [aria-pressed=true] .ui-icon{color:var(--accent)}
#shellActions .desk-shell-tab [aria-pressed]{font-family:var(--font-mono)}
#shellActions .desk-button[aria-pressed] .ui-icon{width:14px;height:14px}
#shellActions .desk-shell-tab:has([aria-pressed=true]){background:var(--surface-hover)}
#shellActions{justify-content:flex-start;gap:2px}
.desk-shell-tabs{display:flex;align-items:center;flex:1;gap:2px;overflow-x:auto;scrollbar-width:none}
.desk-shell-tab{display:flex;flex:none;align-items:center;border-radius:8px;gap:1px;padding-right:4px}
.desk-shell-tab:hover:not(:has([aria-pressed=true])){background:var(--surface-hover)}
.desk-shell-tab .desk-button[aria-pressed]{background:none;color:var(--sidebar-muted);font-size:12px;padding:4px 3px 4px 10px;min-height:28px}
.desk-shell-tab .desk-button[aria-pressed=true]{color:var(--sidebar-ink);font-weight:600}
.desk-shell-tab .desk-icon{width:18px;min-height:18px;padding:0;border-radius:5px;opacity:0}
.desk-shell-tab .desk-icon>.ui-icon{width:12px;height:12px}
.desk-shell-tab:has([aria-pressed=true]) .desk-icon{opacity:.75}
.desk-shell-tab:hover .desk-icon,.desk-shell-tab:focus-within .desk-icon{opacity:1}
#shellView{min-height:148px;padding:4px 0;overflow:hidden;background:var(--canvas)}
#shellView>div{height:100%}
#shellView :is(.xterm,.xterm-viewport){background-color:var(--canvas)}
#shellView .xterm-viewport{scrollbar-width:thin}
#shellAgent .desk-line{min-height:30px;gap:9px}
#shellAgent .desk-line::before{content:"❯";flex:none;color:var(--faint);font:12px var(--font-mono)}
#shellAgent .desk-line .desk-command{flex:1}
#shellAgent .desk-line small{display:inline-flex;align-items:center;gap:5px;flex:none}
#shellAgent .desk-line small::before,.desk-port::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
#shellAgent [data-status=success] small{color:var(--accent-strong)}
#shellAgent :is([data-status=failed],[data-status=error]) small{color:var(--danger)}
#terminalPanel .desk-command{white-space:pre-wrap;font:12px/1.65 var(--font-mono);color:var(--sidebar-ink);margin:0;padding:0;overflow-wrap:anywhere;background:none}
#workbench #terminalPanel .desk-heading{font-size:11.5px;font-weight:550}
#terminalPanel :is(#shellAgent,#shellPorts,#shellJobs):not(:empty){display:grid;gap:4px;max-height:25vh;overflow:auto}
#terminalPanel :is(#shellView:not([hidden]),#shellAgent:not(:empty),#shellJobs:not(:empty))~:is(#shellAgent,#shellJobs,#shellPorts):not(:empty){border-top:1px solid var(--border);padding-top:12px}
#shellPorts .desk-port{width:100%;font:12px var(--font-mono);padding:6px 0;gap:9px}
#shellPorts .desk-port::before{background:var(--accent);margin-left:3px}
#shellPorts .desk-port .ui-icon{order:1;margin-left:auto;width:13px;height:13px;margin-right:7px}
#shellPorts .desk-port:hover{background:var(--surface-hover);color:var(--accent-strong)}
#terminalPanel :is(#shellJobs,#shellAgent):empty{display:none}
#workbench #terminalPanel #shellView{flex:1 1 auto;height:clamp(180px,36vh,560px)}
#shellPorts>.desk-line .desk-hint{margin-left:auto;text-align:right}
#shellPorts>.desk-line{min-height:28px}
#shellPorts>.desk-button:hover{background:var(--surface-hover)}
.message.assistant .rich-text code[role=button]{color:var(--accent);cursor:pointer;text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px}
.message.assistant .rich-text code[role=button]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@container (min-width:356px) {
  #workbench .workbench-tabs .inspector-tab.is-active{flex:0 0 auto;padding-inline:8px;gap:5px}
  #workbench .workbench-tabs .is-active::after{display:block;position:static;height:auto;background:none;content:attr(data-hint);font-size:11.5px;font-weight:550;white-space:nowrap}
}
#workbench .desk-open-document{margin-inline:auto;flex:none;font:500 11.5px var(--font-sans,system-ui);color:var(--accent);gap:5px}
#workbench .desk-open-document :is(span,.ui-icon){color:inherit;font:inherit}
#workbench .desk-open-document:hover{background:var(--surface-hover)}
#workbench summary .desk-open-document{margin:0 0 0 auto}
#workbench .change-actions{align-items:center;flex-wrap:wrap}
#workbench .change-file{min-width:0;display:grid;gap:5px;padding-block:10px}
#workbench .change-file strong{font:550 12px/1.4 var(--font-sans,system-ui);white-space:nowrap;text-overflow:ellipsis}
#workbench .change-file .change-summary-meta{margin:0;font-variant-numeric:tabular-nums}
#workbench .change-diff-stats{display:flex;gap:6px}
#workbench .change-diff-stats :is(ins,del){text-decoration:none;color:var(--accent-strong)}
#workbench .change-diff-stats del{color:var(--danger)}
#browserPreviewPanel:has(>.desk-browser-document)>:not(.desk-browser-document){display:none!important}
.desk-browser-document{display:flex;flex:1;flex-direction:column;gap:12px;min-height:0;min-width:0;padding:12px 16px 14px;overflow:auto;background:var(--sidebar);font-size:12px}
.desk-browser-document .desk-heading{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:13px;color:var(--ink)}
.desk-browser-document .desk-line>.desk-button{flex:none}
.desk-browser-document .desk-document{display:flex;flex:1;flex-direction:column;min-height:180px}
.desk-browser-document>.desk-hint{margin:0;text-align:center}
.desk-view-mode{width:max-content;padding:3px;background:var(--surface-hover);border-radius:10px;gap:1px;margin-bottom:10px}
.desk-view-mode .desk-button{font-size:11.5px;padding:4px 12px;min-height:24px;color:var(--muted)}
.desk-view-mode .desk-button[aria-pressed=true]{background:var(--surface-raised);box-shadow:0 1px 3px var(--border);color:var(--ink-strong)}
.desk-visual{min-width:0;min-height:0;overflow:auto;flex:1}
.desk-visual:not(.is-source){display:grid;place-items:center;overflow:hidden;border:1px solid var(--border);border-radius:12px;background:var(--surface-raised)}
.desk-visual iframe{width:100%;height:clamp(230px,45vh,550px);border:0;background:white}
.desk-visual img{width:100%;height:auto}
.desk-document :is(audio,video){display:block;width:100%;min-width:0;max-height:60vh;margin:auto}
.desk-document video{border-radius:12px}
.desk-browser-document .desk-document>img{max-height:100%;border-radius:12px}
.desk-browser-document .desk-document>.code-block{overflow:auto}
.desk-document select{max-width:65%;font:inherit;background:var(--surface-raised);color:var(--ink);border:1px solid var(--border);border-radius:8px;padding:4px 8px}
#workbench #artifactsPanel:not([hidden]){gap:10px}
#workbench #artifactsPanel .desk-output-title h3{font-size:14px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.desk-output-title .desk-hint{flex:none;font-variant-numeric:tabular-nums}
#workbench #artifactsPanel>.desk-document{display:flex;flex-direction:column;flex:1 0 260px;min-height:0;overflow:auto}
#artifactsPanel .desk-visual:has(>img){background:none;border:0}
#artifactsPanel .desk-visual img{object-fit:contain;max-height:100%;border-radius:10px}
#artifactsPanel .desk-visual iframe{height:100%}
#workbench .desk-output-title h3{flex:1;min-width:0}
#workbench .desk-output-title .desk-output-actions{flex:none;flex-wrap:nowrap;gap:2px}
#workbench .desk-output-actions .desk-button{margin:0;padding:6px;width:30px;height:30px;justify-content:center;color:var(--muted)}
#workbench .desk-output-actions .desk-button span{display:none}
#workbench .desk-output-actions .desk-button .ui-icon{width:16px;height:16px;color:inherit}
#workbench .desk-output-actions .desk-button:is(:hover,:focus-visible){color:var(--accent)}
.desk-versions{border-top:1px solid var(--border);padding-top:10px}
.desk-versions summary{cursor:pointer;color:var(--sidebar-muted);font-size:12px}
.desk-strip{display:flex;position:relative;gap:8px;overflow:auto;padding:6px 2px;scroll-snap-type:x proximity;scrollbar-width:thin}
#workbench .desk-strip .desk-thumb{flex:none;gap:7px;border-radius:9px;padding:6px 9px;scroll-snap-align:center;overflow:hidden;background:var(--surface-subtle);border:1px solid transparent}
#workbench .desk-strip .desk-thumb[aria-pressed=true]{border-color:color-mix(in srgb,var(--accent) 48%,transparent);background:var(--surface-raised);color:var(--ink-strong)}
.desk-thumb span{font-size:12px;max-width:122px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk-capacity-summary{background:var(--canvas);padding:14px;border-radius:14px;justify-content:flex-start;gap:14px;font-variant-numeric:tabular-nums}
.desk-capacity-summary>div:last-child{display:grid;gap:4px}
.desk-capacity{flex:none;position:relative;width:clamp(70px,22cqw,110px);aspect-ratio:1;display:grid;place-items:center;border-radius:50%;background:none}
.desk-capacity:before{content:"";position:absolute;inset:5px;border-radius:50%;background:conic-gradient(var(--dial-ink,var(--accent)) var(--desk-used),var(--border) 0);mask:radial-gradient(farthest-side,transparent calc(100% - 6px),black calc(100% - 5px))}
.desk-capacity strong{font-size:clamp(14px,4.5cqw,22px);font-weight:550}
.desk-capacity progress{position:absolute;opacity:0;pointer-events:none}
@media(prefers-reduced-motion:no-preference){
  #artifactsPanel>.desk-document>:not(.desk-hint){animation:desk-reveal .22s ease-out}
  .desk-thumb{transition:transform .16s,background .16s}
  .desk-thumb:hover{transform:translateY(-1px)}
}
@keyframes desk-reveal{from{opacity:.45;transform:translateY(4px) scale(.99)}}
.message-content .reply-media{width:min(100%,540px);margin:12px 0;min-width:0}
.reply-media .desk-document{overflow:hidden;border-radius:14px}
.reply-media .desk-document img,.reply-media .desk-document video{margin:0;object-fit:contain}
.reply-media .desk-line{padding-top:5px;font-size:12px}
.reply-media .desk-button:first-child span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk-pdf{min-height:0;overflow:auto;flex:1;margin-top:10px}
.desk-pdf canvas{display:block;width:100%;height:auto;border-radius:5px}
.desk-pager{justify-content:center;flex-wrap:wrap;gap:8px}
.desk-pager input{font:inherit;text-align:center;width:5ch;padding:4px;border-radius:6px;border:1px solid var(--border);color:var(--ink);background:var(--surface-raised)}
.desk-office{min-width:0;min-height:0;overflow:auto;flex:1;margin-top:10px}
.desk-paper,.desk-slide{background:#fff;color:#222;border:1px solid var(--border);border-radius:4px;user-select:text;-webkit-user-select:text;white-space:pre-wrap;overflow-wrap:anywhere}
.desk-paper{padding:9% 10%;min-height:100%;font:11pt/1.55 Georgia,serif}
.desk-paper p{margin:0 0 .6em;min-height:1em}
.desk-paper table,.desk-slide table{border-collapse:collapse;width:100%}
.desk-paper td,.desk-slide td{border:1px solid #ccc;padding:.3em}
.desk-slide{container-type:inline-size;position:relative;overflow:hidden;box-sizing:border-box}
.desk-shape{font-size:3cqw;line-height:1.2;padding:1cqw 3cqw;box-sizing:border-box}
.desk-shape p{margin:0}
.desk-shape.title,.desk-shape.ctrTitle{font-size:5.8cqw;padding-top:5cqw}
.desk-shape.ctrTitle{text-align:center;padding-top:24%}
.desk-shape.subTitle{text-align:center;font-size:3.6cqw;color:#52535a}
.desk-shape[style*="absolute"]{padding:.4cqw 1cqw}
.desk-prose{background:var(--surface-raised);border:1px solid var(--border);border-radius:10px;padding:16px;white-space:pre-wrap;line-height:1.8;overflow-wrap:anywhere;user-select:text;-webkit-user-select:text}
.desk-table{overflow:auto;max-height:55vh;border:1px solid var(--border);border-radius:10px;background:var(--surface-raised);user-select:text;-webkit-user-select:text}
.desk-browser-document .desk-table{max-height:100%}
.desk-table table{border-collapse:separate;border-spacing:0;min-width:100%;text-align:left;font-size:12px;line-height:1.5;font-variant-numeric:tabular-nums}
.desk-table :is(th,td){min-width:6em;max-width:23em;padding:8px 10px;white-space:pre-wrap;overflow-wrap:anywhere;border-bottom:1px solid var(--border);vertical-align:top}
.desk-table th{position:sticky;top:0;background:var(--sidebar);font-weight:600}
.desk-table .desk-sheet-ink{color:var(--sheet-ink)}
:root[data-theme="dark"] .desk-table .desk-sheet-ink{color:color-mix(in srgb,var(--sheet-ink) 48%,var(--ink-strong))}
.desk-table tr:last-child td{border:0}
.desk-table tr:hover td{background:var(--surface-hover)}
.desk-browser-document .desk-visual{grid-template:100%/100%}
.desk-browser-document .desk-visual iframe{height:100%;max-height:none}
.desk-browser-document .desk-visual:has(>img){background:none;border:0}
.desk-browser-document .desk-visual img{max-height:100%;border-radius:12px;object-fit:contain}
@container (max-width:340px){
  #workbench .desk-line .desk-open-document{margin:0}
  #workbench .desk-line:not(.desk-output-title,.desk-output-actions):has(.desk-open-document){flex-wrap:wrap}
}
/* Status and direct manipulation. No ambient movement in idle modules. */
#workbench .desk-file .desk-format{
  position:relative;min-height:26px;padding-top:4px;border-radius:4px;
  clip-path:polygon(0 0,calc(100% - 7px) 0,100% 7px,100% 100%,0 100%)
}
.desk-file .desk-format::before{
  content:"";position:absolute;inset:0 0 auto auto;width:7px;height:7px;
  border-bottom-left-radius:2px;background:currentColor;opacity:.3
}
.desk-tree .desk-folder-change{width:6px;height:6px;border-radius:50%;background:currentColor;margin-right:4px}
.desk-file[aria-busy=true] .desk-format{color:var(--brand-crust)}
#workbench .change-card .change-summary-meta{flex-wrap:wrap;row-gap:2px}
#workbench .desk-diff-balance{
  display:inline-block;width:42px;height:6px;border-radius:2px;
  background:linear-gradient(90deg,var(--accent) var(--added),var(--danger) var(--added));
  mask:repeating-linear-gradient(90deg,black 0 7px,transparent 7px 9px)
}
#workbench .change-card[open] summary{background:color-mix(in srgb,var(--accent) 4%,transparent)}
#workbench .change-card summary:hover{background:var(--surface-hover)}
#workbench .task-overview-stats .desk-stepped{
  height:6px;mask:repeating-linear-gradient(90deg,black 0 calc(var(--plan-step) - 2px),transparent calc(var(--plan-step) - 2px) var(--plan-step))
}
#workbench .task-overview-card.is-running .task-overview-status{color:var(--accent-strong)}
#workbench .task-overview-card[data-outcome=failed] .task-overview-status{color:var(--danger)}
#workbench .task-overview-card:is([data-outcome=interrupted],[data-outcome=paused]) .task-overview-status{color:var(--muted)}
#workbench #planReview .is-in_progress .review-text{color:var(--ink-strong);font-weight:600}
#workbench .desk-thumbnail{width:40px;height:28px;flex:none;border-radius:5px}
#workbench .desk-thumb:has(.desk-thumbnail){padding-block:3px}
.desk-capacity.is-at-limit{--dial-ink:var(--brand-crust)}
.desk-threshold{position:absolute;inset:1px auto 1px calc(50% - 1px);width:2px;pointer-events:none}
.desk-threshold::before{content:"";display:block;height:12px;border-radius:2px;background:var(--muted);box-shadow:0 0 0 1px var(--canvas)}
.desk-context-row:has([aria-pressed=true]) .desk-format{background:color-mix(in srgb,currentColor 15%,transparent)}
#shellAgent .desk-line[data-status]{border-radius:8px;padding:4px 7px;align-items:baseline}
#shellAgent .desk-line[aria-busy=true]{background:color-mix(in srgb,var(--accent) 7%,transparent)}
#shellAgent .desk-line[aria-busy=true] small,#shellAgent .desk-line[aria-busy=true]::before{color:var(--accent-strong)}
#shellAgent .desk-line[data-status=success] small::before{border-radius:0;background:none;width:8px;height:5px;border:solid currentColor;border-width:0 0 1.5px 1.5px;rotate:-45deg;translate:0 -1px}
#shellAgent [data-status=denied] small{color:var(--danger)}
#shellAgent .desk-line[data-status]:hover{background:var(--surface-hover)}
#shellPorts:not(:empty){grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr))}
#shellPorts>.desk-line{grid-column:1/-1}
#shellPorts .desk-port{padding:9px 10px;background:color-mix(in srgb,var(--accent) 6%,transparent);border-radius:10px}
#shellPorts .desk-port span{font-variant-numeric:tabular-nums}
#shellPorts .desk-port .ui-icon{margin-right:0}
#shellActions .desk-shell-tab.is-closed [aria-pressed] .ui-icon{color:var(--muted)}
#shellActions .desk-shell-tab.is-closed [aria-pressed] span{text-decoration:line-through;color:var(--muted)}
#shellAgent:not(:empty){background:var(--surface-subtle);border-radius:12px;padding:10px}
#shellAgent:not(:empty) .desk-heading{padding-inline:7px}
#terminalPanel #shellView:not([hidden])~#shellAgent:not(:empty){border-top:0;padding-top:10px}
#terminalPanel #shellAgent:not(:empty)~#shellPorts:not(:empty){border-top:0;padding-top:0}
#shellPorts .desk-port:hover .ui-icon{color:inherit}
@property --desk-used{syntax:"<angle>";inherits:true;initial-value:0deg}
@keyframes desk-meter{from{--desk-used:var(--desk-from)}}
@keyframes desk-pulse{50%{opacity:.48;scale:.8}}
@keyframes desk-write{from{background:color-mix(in srgb,var(--accent) 18%,transparent)}}
@keyframes desk-read{to{rotate:360deg}}
@media(prefers-reduced-motion:no-preference){
  #workbench :is(.desk-button,.task-action-card,.change-card summary,.browser-shortcut,.desk-shell-tab){
    transition:background-color .15s,color .15s,translate .18s,scale .14s
  }
  #workbench :is(.desk-button,.task-action-card,.browser-shortcut):not(:disabled):active{scale:.985}
  #workbench :is(.desk-format,.desk-button>.ui-icon,.task-action-icon,.browser-slate-back,.browser-slate-card){
    transition:translate .24s cubic-bezier(.22,1,.36,1),rotate .24s,color .16s
  }
  #workbench .task-action-card::after{transition:translate .2s}
  #workbench :is(.desk-file,.task-action-card):hover:not(:disabled) :is(.desk-format,.task-action-icon){translate:0 -1px;rotate:-5deg}
  #workbench .desk-file[aria-expanded]:hover>.ui-icon{translate:1px -1px;rotate:-6deg}
  #workbench .task-action-card:hover:not(:disabled)::after,#workbench .desk-port:hover>.ui-icon{translate:1px -1px}
  #workbench .desk-context-row .desk-button[aria-pressed]:hover>.ui-icon{rotate:-16deg}
  #workbench .desk-written{animation:desk-write 1.1s ease-out}
  #workbench .desk-capacity.is-updating{animation:desk-meter .42s cubic-bezier(.22,1,.36,1)}
  #workbench .task-overview-card.is-running .task-overview-status::before,
  #workbench #planReview .is-in_progress .review-marker::after,
  #shellAgent [aria-busy=true] small::before,.desk-file[aria-busy=true] .desk-format::before{animation:desk-pulse 1.5s ease-in-out infinite}
  #shellPorts[aria-busy=true] .desk-icon .ui-icon,.desk-bar:has(~.desk-tree[aria-busy=true]) .ui-icon{animation:desk-read .9s linear infinite}
  #workbench .browser-shortcut:hover{translate:0 -2px}
  #workbench .browser-intro:has(.browser-shortcut:hover) .browser-slate-back{translate:4px -3px}
  #workbench .browser-intro:has(.browser-shortcut:hover) .browser-slate-card{translate:0 -2px}
}
@keyframes desk-hint{from{opacity:0}to{opacity:1}}
@container (max-width:360px){
  #workbench.has-desk-rail{--desk-inset:14px}
  #workbench .workbench-header{padding-inline:8px;gap:2px}
  #workbench .workbench-tabs .inspector-tab{flex-basis:29px}
  #workbench .inspector-content:not([hidden]){padding-inline:14px}
}
`;
