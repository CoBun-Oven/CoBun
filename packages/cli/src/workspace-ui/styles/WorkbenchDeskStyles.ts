/** The inspector shares paper and control finishes with the editor. */
export const WEB_UI_WORKBENCH_DESK_STYLES = String.raw`
#workbench {background:var(--desk-paper);color:var(--sidebar-ink);container-type:inline-size}
#workbench [hidden]{display:none!important}
#workbench:not(.has-desk-rail) .workbench-header{position:relative;z-index:6}
#workbench .workbench-header{padding:0 12px;gap:6px;background:var(--desk-toolbar);backdrop-filter:blur(14px) saturate(1.06);-webkit-backdrop-filter:blur(14px) saturate(1.06)}
#workbench .workbench-header::after{background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--border-strong) 62%,transparent) 14%,color-mix(in srgb,var(--border-strong) 62%,transparent) 86%,transparent)}
#workbench .workbench-tabs{flex:0 1 auto;gap:2px;overflow:visible;padding:2.5px;background:light-dark(rgb(0 0 0 / 4%),rgb(255 255 255 / 6%));border:1px solid light-dark(rgb(0 0 0 / 5.5%),rgb(255 255 255 / 7%));border-radius:10px;box-shadow:none}
#workbench .workbench-tabs .inspector-tab{box-sizing:border-box;position:relative;flex:0 0 auto;min-width:32px;justify-content:center;padding:0 7px;height:27px;border:1px solid transparent;border-radius:7.5px;box-shadow:none;color:var(--sidebar-muted);background:none}
#workbench .workbench-tabs .ui-icon{width:16px;height:16px;stroke-width:1.8;flex:none}
#workbench .workbench-tabs :is(#filesTab,#terminalTab,#browserTab) .ui-icon{width:17px;height:17px}
@media(prefers-reduced-motion:no-preference){
 #workbench .workbench-tabs .inspector-tab{transition:background-color .15s var(--ui-ease-out,ease),color .15s var(--ui-ease-out,ease),border-color .15s var(--ui-ease-out,ease),transform .15s var(--ui-ease-spring,ease)}
 #workbench .workbench-tabs .inspector-tab:active{transform:scale(.95)}
 #workbench .workbench-tabs .inspector-tab:active .ui-icon{scale:.9}
}
#workbench .workbench-tabs button:not(.is-active):hover{background:light-dark(rgb(0 0 0 / 4.5%),rgb(255 255 255 / 7%));color:var(--ink-strong)}
#workbench .workbench-tabs .is-active{background:light-dark(#ffffff,#2b2723);color:var(--accent-strong);border-color:light-dark(rgb(0 0 0 / 8%),rgb(255 255 255 / 10%));box-shadow:none}
:root:not([data-input-mode="pointer"]) #workbench .workbench-tabs .inspector-tab:focus-visible{outline:none;box-shadow:var(--ui-focus-ring,0 0 0 1.5px var(--accent-glow))}
:root[data-input-mode="pointer"] #workbench .workbench-tabs .inspector-tab:focus-visible{outline:none;box-shadow:none}
@media (hover:hover) and (pointer:fine){
  #workbench .workbench-tabs button:hover::before{position:absolute;content:attr(data-hint);animation:desk-hint .15s .42s backwards;z-index:8;inset:auto auto -32px 0;font-size:11px;background:var(--ink-strong);color:var(--canvas);padding:4px 8px;white-space:nowrap;border-radius:7px;box-shadow:0 4px 12px rgba(0,0,0,.18);pointer-events:none}
  #workbench .workbench-tabs :is(#contextTab,#artifactsTab,#browserTab):hover::before{inset:auto 0 -32px auto}
}
/* The native rail owns module selection. Keep the tablist reachable by keyboard. */
.app-shell.has-desk-rail #tasksButton,#workbench.has-desk-rail .workbench-header>.icon-button{display:none}
/* The native rail owns navigation. Keep its keyboard tabs available without covering the active module. */
#workbench.has-desk-rail .workbench-header{
  position:absolute;inset:0 auto auto 0;width:1px;height:1px;min-height:0;padding:0;
  clip-path:inset(50%);overflow:hidden;pointer-events:none
}
:root[data-input-mode="keyboard"] #workbench.has-desk-rail:has(>.workbench-header :focus-visible)::before{
  content:"";position:absolute;z-index:3;pointer-events:none;
  inset:5px var(--desk-end,5px) auto var(--desk-start,5px);
  height:calc(var(--workspace-header-height,52px) - 10px);border-radius:var(--ui-radius-xs,7px);
  box-shadow:var(--ui-focus-ring)
}
.desk-expand,.desk-close{display:none}
#workbench.has-desk-rail .desk-expand:not([hidden]),#workbench.has-desk-rail .desk-close:not([hidden]){position:absolute;top:calc((var(--workspace-header-height,52px) - 28px)/2);right:12px;display:grid;place-items:center;width:28px;height:28px;min-height:0;padding:0;border:0;border-radius:999px;background:transparent;z-index:4;opacity:.9;color:var(--sidebar-muted);box-sizing:border-box;transition:opacity .12s,color .15s,transform .13s var(--ui-ease-spring,ease)}
#workbench.has-desk-rail :is(.desk-expand,.desk-close)::after{content:"";position:absolute;inset:2px;border-radius:999px;border:1px solid transparent;background:transparent;pointer-events:none;transition:background-color .14s ease,border-color .14s ease}
#workbench.has-desk-rail .desk-close:not([hidden]){opacity:.88;color:var(--ink)}
#workbench.has-desk-rail:is(:hover,:focus-within) :is(.desk-expand,.desk-close):not([hidden]){opacity:1}
#workbench.has-desk-rail :is(.desk-expand,.desk-close):hover{background:transparent;color:var(--ink-strong)}
#workbench.has-desk-rail :is(.desk-expand,.desk-close):hover::after{background:light-dark(rgb(28 25 23 / 3.2%),rgb(255 255 255 / 6.5%));border-color:light-dark(rgb(28 25 23 / 5.5%),rgb(255 255 255 / 8%))}
#workbench.has-desk-rail :is(.desk-expand,.desk-close):active{transform:scale(.94)}
:root:not([data-input-mode="pointer"]) #workbench.has-desk-rail :is(.desk-expand,.desk-close):focus-visible{outline:none;box-shadow:var(--ui-focus-ring,0 0 0 1.5px var(--accent-glow))}
:root[data-input-mode="pointer"] #workbench.has-desk-rail :is(.desk-expand,.desk-close):focus-visible{outline:none;box-shadow:none}
#workbench.has-desk-rail :is(.desk-expand,.desk-close) .ui-icon{width:17px;height:17px}
.desk-expand[aria-pressed=true] .focus-icon-expand,.desk-expand[aria-pressed=false] .focus-icon-collapse{display:none}
/* The first visible row shares the chat title bar's baseline, even with an inset body. */
#workbench.has-desk-rail{--desk-inset:20px}
#workbench.has-desk-rail:has(>:is(.desk-expand,.desk-close):not([hidden])){--desk-end:50px}
#workbench.has-desk-rail :is(.inspector-content:has(>.desk-bar),#changesPanel:has(>#approvalDiffDetail[hidden]),.desk-browser-document,#artifactsPanel:has(>.desk-heading:first-child)){padding-top:0}
#workbench.has-desk-rail :is(.desk-bar,.workbench-run>.inspector-tabs,.desk-browser-document>.desk-line:first-child,#approvalDiffDetail[hidden]+.changes-summary-section>.section-heading,#artifactsPanel>.desk-heading:first-child){
  flex:none;order:-1;position:sticky;top:0;z-index:2;display:flex;align-items:center;box-sizing:border-box;
  min-height:var(--workspace-header-height,52px);padding-block:6px;border-bottom:1px solid var(--desk-header-edge,var(--border));
  background:var(--desk-toolbar);backdrop-filter:blur(14px) saturate(1.06);-webkit-backdrop-filter:blur(14px) saturate(1.06)
}
#workbench.has-desk-rail :is(.desk-bar,.desk-browser-document>.desk-line:first-child,#approvalDiffDetail[hidden]+.changes-summary-section>.section-heading,#artifactsPanel>.desk-heading:first-child){
  margin-inline:calc(-1 * var(--desk-inset));padding-inline:var(--desk-start,var(--desk-inset)) var(--desk-end,var(--desk-inset));margin-top:0
}
#workbench.has-desk-rail:has(>:is(.desk-expand,.desk-close):not([hidden])) :is(.workbench-run>.inspector-tabs,.browser-tab-bar,.browser-tab-bar[hidden]+.browser-navigation){padding-right:var(--desk-end)}
#workbench.has-desk-rail .desk-browser-document{--desk-inset:16px}
#workbench.has-desk-rail :is(.browser-tab-bar,.browser-tab-bar[hidden]+.browser-navigation){
  box-sizing:border-box;min-height:var(--workspace-header-height,52px)
}
#workbench.has-desk-rail .desk-bar .desk-search{font-size:12px;padding-block:5px;min-height:30px;height:30px}
#workbench.has-desk-rail .workbench-run>.inspector-tabs{align-items:center}
#workbench.has-desk-rail #approvalDiffDetail:not([hidden]) #approvalDiffTitle{padding-right:var(--desk-end,0px)}
#workbench .changes-summary-section:first-child,#workbench #approvalDiffDetail[hidden]+.changes-summary-section{padding-top:0;border-top:0}
#workbench .detail-section:has(#toolHistory>.review-empty:only-child)+.activity-section{border-top:0;padding-top:0}
@media(min-width:901px){
  /* Keep the rail action, header and Mac window buttons on one baseline. */
  :is(.sidebar-collapsed,.sidebar-workbench-collapsed) .is-preview-focus:not(:has(#jumpApproval:not([hidden]))) #workbench.has-desk-rail{--desk-start:var(--navigation-inset,96px)}
  :is(.sidebar-collapsed,.sidebar-workbench-collapsed) .is-preview-focus:not(:has(#jumpApproval:not([hidden]))) #workbench.has-desk-rail :is(.workbench-run>.inspector-tabs,.browser-tab-bar,.browser-tab-bar[hidden]+.browser-navigation){padding-left:var(--desk-start)}
}
#workbench .workbench-tab-dot{position:absolute;right:5px;top:5px;width:5px;height:5px}
#workbench .workbench-tabs button:has(.is-nonzero) .workbench-tab-dot{display:none}
#workbench #changesTabCount{display:none}
#workbench #changesTabCount.is-nonzero{display:inline-flex;align-items:center;justify-content:center;position:absolute;top:2px;right:2px;margin:0;min-width:14px;height:14px;padding:0 3.5px;font-size:9px;font-weight:600;line-height:1;border-radius:999px;background:var(--accent-strong);color:var(--canvas)}
#workbench .inspector-content:not([hidden]){padding:15px 20px 24px;gap:14px;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:none;scrollbar-gutter:auto}
#workbench :is(.inspector-content,.desk-browser-document,.desk-visual,.desk-document,.desk-surface .code-viewport,.desk-office,.desk-pdf,.desk-table,.output-viewport,.album-options,.desk-shell-tabs,#shellAgent,#shellPorts,#shellJobs)::-webkit-scrollbar{display:none;width:0;height:0}
#workbench :is(.desk-browser-document,.desk-visual,.desk-document,.desk-surface .code-viewport,.desk-office,.desk-pdf,.desk-table,.album-options,#shellAgent,#shellPorts,#shellJobs){scrollbar-width:none}
#workbench .inspector-content>*{flex-shrink:0;min-width:0}
#workbench .tab-panel:not([hidden]){gap:16px}
#workbench .detail-section,#workbench .task-overview-card,#workbench .task-action-card,#workbench .task-overview-stats>div,#workbench .review-row{background:transparent;border:0;box-shadow:none;border-radius:0;padding:0}
#workbench :is(.detail-section,.task-actions){padding-block:12px 4px;border-top:1px solid var(--border)}
#workbench #verificationGroup{padding:0;border:1px solid var(--desk-card-border);border-radius:14px;background:var(--desk-card);overflow:hidden}
#workbench .detail-section:first-child{border:0;padding-top:0}
#workbench :is(.workbench-run,#runContent,.tab-panel,.task-overview,.task-action-card>span){min-width:0}
#workbench .task-overview{min-height:0}
#workbench .task-overview-card{display:grid;gap:10px;background:transparent;border:0;border-radius:0;padding:4px 2px 2px;box-shadow:none}

#workbench .task-overview-stats progress{width:100%;flex:0 0 auto;height:4.5px;margin-top:3px;appearance:none;border:none;border-radius:999px;overflow:hidden;accent-color:var(--accent)}
#workbench .task-overview-stats progress::-webkit-progress-bar{background:color-mix(in srgb,var(--ink) 8%,transparent)}
#workbench .task-overview-stats progress::-webkit-progress-value{background:var(--accent);border-radius:999px}
#workbench .task-overview-title{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:10px 8px}
#workbench .task-overview-title strong{grid-column:1/-1;color:var(--ink-strong);font-size:17px;font-weight:650;letter-spacing:-.015em;line-height:1.45;white-space:normal;overflow-wrap:anywhere}
#workbench .task-overview-status{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;background:color-mix(in srgb,currentColor 8%,transparent);border-radius:999px;color:var(--accent-strong);font-size:11.5px;font-weight:550;line-height:1.35;letter-spacing:0;text-transform:none;width:max-content}
#workbench .task-overview-status::before{display:none;content:"";border-radius:50%;width:6px;height:6px;background:currentColor}
#workbench .task-overview-card.is-running .task-overview-status::before{display:inline-block}
#workbench .desk-model{justify-self:end;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;max-width:100%;font-size:12px;color:var(--muted)}

#workbench .task-overview-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0;margin-top:4px;padding:0;border-radius:13px;background:var(--desk-card);border:1px solid var(--desk-card-border);box-shadow:none;overflow:hidden}
#workbench .task-overview-stats:has(>div:nth-child(2):last-child),
#workbench .task-overview-stats:has(>div:nth-child(4)){grid-template-columns:repeat(2,minmax(0,1fr))}
#workbench .task-overview-stats:has(>div:only-child){grid-template-columns:minmax(0,1fr)}
#workbench .task-overview-stats>div{display:flex;flex-direction:column;gap:3px;align-items:stretch;justify-content:flex-start;min-width:0;padding:10px 12px;border-radius:0;background:transparent;box-shadow:none}
#workbench .task-overview-stats>div+div{border-left:1px solid light-dark(rgb(28 25 23 / 6.5%),rgb(255 248 238 / 7.5%))}
#workbench .task-overview-stats:has(>div:nth-child(4))>div:nth-child(odd){border-left:0}
#workbench .task-overview-stats:has(>div:nth-child(4))>div:nth-child(n+3){border-top:1px solid light-dark(rgb(28 25 23 / 6.5%),rgb(255 248 238 / 7.5%))}
#workbench .task-overview-stats dt{font-size:11px;font-weight:500;line-height:1.3;color:var(--muted);margin:0}
#workbench .task-overview-stats dd{font-size:14px;font-weight:620;line-height:1.3;color:var(--ink-strong);margin:0;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#workbench .task-overview-stats small{font-size:11px;line-height:1.35;color:var(--faint);margin:0;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@container (max-width:330px){
  #workbench .task-overview-stats:not(:has(>div:nth-child(4))){grid-template-columns:repeat(2,minmax(0,1fr))}
  #workbench .task-overview-stats:not(:has(>div:nth-child(4)))>div:nth-child(3){grid-column:1/-1;border-left:0;border-top:1px solid light-dark(rgb(28 25 23 / 6.5%),rgb(255 248 238 / 7.5%))}
}
#workbench .workbench-run>.inspector-tabs{display:flex;align-items:center;padding:8px var(--desk-inset,20px);gap:4px;border:0;background:none}
#workbench:not(.has-desk-rail) .workbench-run>.inspector-tabs{padding:10px var(--desk-inset,20px) 0}
#workbench .workbench-run .inspector-tabs-track{position:relative;isolation:isolate;display:inline-flex;align-items:center;width:fit-content;padding:2.5px;gap:2px;border-radius:999px;border:0;background:var(--control-track,light-dark(rgb(28 25 23 / 4.8%),rgb(255 248 238 / 7%)));box-shadow:var(--control-well,none)}
#workbench .workbench-run .inspector-tabs-track[data-seg-ready="true"]::before{content:"";position:absolute;top:0;left:0;width:var(--seg-w,0px);height:var(--seg-h,0px);transform:translate3d(var(--seg-x,0px),var(--seg-y,0px),0);border-radius:999px;background:var(--control-face,light-dark(#ffffff,#2b2723));box-shadow:var(--control-depth,0 1px 2px rgb(0 0 0 / 6%));box-sizing:border-box;pointer-events:none;z-index:0}
@media (prefers-reduced-motion:no-preference){#workbench .workbench-run .inspector-tabs-track[data-seg-animate="true"]::before{transition:transform 230ms cubic-bezier(.32,1.24,.42,1),width 230ms cubic-bezier(.32,1.24,.42,1)}}
#workbench .workbench-run .inspector-tabs-track button{
  position:relative;z-index:1;height:26px;padding:0 12px;border:0;border-radius:999px;box-shadow:none;background:none;color:var(--muted);font-size:12.5px;font-weight:450;
  transition:color .14s ease
}
#workbench .workbench-run .inspector-tabs-track button:not(.is-active):hover{color:var(--ink-strong)}
#workbench .workbench-run .inspector-tabs-track button.is-active{color:var(--ink-strong);background:var(--control-face,light-dark(#ffffff,#2b2723));box-shadow:var(--control-depth,none);font-weight:550;cursor:default}
#workbench .workbench-run .inspector-tabs-track[data-seg-ready="true"] button.is-active{background:transparent;box-shadow:none}
#workbench .workbench-run .inspector-tabs-track button:active{transform:none}
:root:not([data-input-mode="pointer"]) #workbench .workbench-run .inspector-tabs-track button:focus-visible{outline:none;box-shadow:var(--ui-focus-ring,0 0 0 1.5px var(--accent-glow))}
#workbench .task-actions{padding-top:14px}
#workbench .task-delivery{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;min-width:0}
#workbench .task-delivery small{flex:1 0 100%;font-size:11px;color:var(--muted)}
#workbench .task-delivery button,.tool-card .check-media-result{display:inline-flex;align-items:center;min-height:28px;border:0;background:color-mix(in srgb,var(--accent-strong) 7.5%,transparent);color:var(--accent-strong);font-size:12px;line-height:1.35;font-weight:500;padding:4px 11px;border-radius:999px;max-width:100%;overflow-wrap:anywhere;cursor:pointer;transition:background-color 140ms ease,color 140ms ease,transform 130ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1))}
#workbench .task-delivery button:hover,.tool-card .check-media-result:hover{background:color-mix(in srgb,var(--accent-strong) 14%,transparent)}
#workbench .task-delivery button.needs-attention{color:var(--desk-warning-ink,var(--warning));background:color-mix(in srgb,var(--brand-crust) 10%,transparent)}
#workbench .task-delivery button.needs-attention:hover{background:color-mix(in srgb,var(--brand-crust) 17%,transparent)}
#workbench .task-delivery button:active:not(:disabled),.tool-card .check-media-result:active:not(:disabled){transform:scale(.97)}
#workbench .task-overview-guidance{margin:0;padding:7px 10px;border-radius:10px;border:1px solid light-dark(rgb(184 118 56 / 20%),rgb(226 177 112 / 22%));background:light-dark(rgb(184 118 56 / 6%),rgb(226 177 112 / 9%));color:var(--ink);font-size:12px;line-height:1.5}
#workbench .task-overview-card[data-outcome=failed] .task-overview-guidance{border-color:light-dark(rgb(184 68 66 / 20%),rgb(232 137 132 / 24%));background:light-dark(rgb(184 68 66 / 6%),rgb(232 137 132 / 9%))}
#workbench .task-extensions{display:grid;gap:10px;padding-top:2px;border:0}
#workbench .task-extensions:not(:has(>.task-extensions-grid>details:not([hidden]))){display:none}
#workbench .task-extensions-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;min-width:0}
@container (max-width:320px){#workbench .task-extensions-grid{grid-template-columns:minmax(0,1fr)}}
#workbench #tasksPanel:has(.task-extensions-grid>details.task-bento-module[open]){min-height:100%;display:flex;flex-direction:column}
#workbench #tasksPanel:has(.task-extensions-grid>details.task-bento-module[open])>:not(.task-extensions),
#workbench #tasksPanel:has(.task-extensions-grid>details.task-bento-module[open]) .task-extensions>.section-heading,
#workbench #tasksPanel:has(.task-extensions-grid>details.task-bento-module[open]) .task-extensions-grid>details:not([open]){display:none}
#workbench #tasksPanel:has(.task-extensions-grid>details.task-bento-module[open]) .task-extensions{flex:1;display:flex;flex-direction:column;padding-top:0;gap:0}
#workbench #tasksPanel:has(.task-extensions-grid>details.task-bento-module[open]) .task-extensions-grid{flex:1;display:flex;flex-direction:column;gap:0}
#workbench details.task-bento-module{--bento-tint:#3f7d70;min-width:0;font-size:12px;line-height:1.55;color:var(--sidebar-ink)}
#workbench details.task-bento-module.is-inspection{--bento-tint:#c98234}
#workbench details.task-bento-module:not([open]){
  border:1px solid var(--desk-card-border);border-radius:14px;overflow:hidden;
  background:
    radial-gradient(ellipse 115px 90px at 14% 12%,light-dark(color-mix(in srgb,var(--bento-tint) 6.5%,transparent),color-mix(in srgb,var(--bento-tint) 13%,transparent)),transparent 76%),
    var(--desk-card);
  transition:border-color 150ms ease,transform 170ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1)),background-color 150ms ease
}
#workbench details.task-bento-module:not([open]):hover{
  background:
    radial-gradient(ellipse 135px 104px at 14% 12%,light-dark(color-mix(in srgb,var(--bento-tint) 11.5%,transparent),color-mix(in srgb,var(--bento-tint) 20%,transparent)),transparent 76%),
    var(--desk-card-hover);
  border-color:color-mix(in srgb,var(--bento-tint) 30%,var(--desk-card-border));
  transform:scale(1.014)
}
#workbench details.task-bento-module:not([open]):active{transform:scale(.986)}
:root:not([data-input-mode="pointer"]) #workbench details.task-bento-module:not([open]):has(>summary.task-bento-trigger:focus-visible){box-shadow:var(--ui-focus-ring,0 0 0 1.5px var(--accent-glow))}
:root:not([data-input-mode="pointer"]) #workbench details.task-bento-module:not([open])>summary.task-bento-trigger:focus-visible{outline:none}
#workbench details.task-bento-module>summary.task-bento-trigger{cursor:pointer;list-style:none;user-select:none;-webkit-user-select:none}
#workbench details.task-bento-module>summary::-webkit-details-marker{display:none}
#workbench details.task-bento-module:not([open])>summary.task-bento-trigger{
  display:flex;flex-direction:column;justify-content:space-between;gap:12px;min-height:100px;padding:13px 13px 12px;box-sizing:border-box
}
#workbench details.task-bento-module:not([open]) .task-subview-bar{display:none}
#workbench .task-bento-card-head{display:flex;align-items:center;gap:6px;width:100%;min-width:0}
#workbench .task-bento-icon{
  flex:none;width:30px;height:30px;border-radius:9px;display:grid;place-items:center;
  color:light-dark(color-mix(in srgb,var(--bento-tint) 86%,#1c1917),color-mix(in srgb,var(--bento-tint) 72%,#ffffff));
  background:light-dark(color-mix(in srgb,var(--bento-tint) 10%,transparent),color-mix(in srgb,var(--bento-tint) 17%,transparent));
  border:1px solid light-dark(color-mix(in srgb,var(--bento-tint) 14%,transparent),color-mix(in srgb,var(--bento-tint) 22%,transparent));
  transition:transform 180ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1)),background-color 150ms ease
}
#workbench .task-bento-icon .ui-icon{width:16px;height:16px;stroke-width:1.75}
#workbench details.task-bento-module:not([open]):hover .task-bento-icon{
  transform:scale(1.05);
  background:light-dark(color-mix(in srgb,var(--bento-tint) 15%,transparent),color-mix(in srgb,var(--bento-tint) 24%,transparent))
}
#workbench .task-bento-badge,#workbench .task-subview-meta{
  margin-inline-start:auto;flex:none;font-size:10.5px;font-weight:560;line-height:16px;padding:1.5px 7px;border-radius:999px;white-space:nowrap;
  color:var(--muted);background:light-dark(rgb(28 25 23 / 5.5%),rgb(255 248 238 / 8%))
}
#workbench :is(.task-bento-badge,.task-subview-meta).is-active{
  color:var(--accent-strong);background:light-dark(rgb(47 107 95 / 11%),rgb(122 179 167 / 18%))
}
#workbench .task-bento-chevron{
  flex:none;display:grid;place-items:center;width:16px;height:16px;color:var(--muted);opacity:.68;
  transition:transform 160ms var(--ui-ease-out,ease),opacity 140ms ease,color 140ms ease
}
#workbench .task-bento-badge[hidden]+.task-bento-chevron{margin-inline-start:auto}
#workbench .task-bento-chevron .ui-icon{width:13.5px;height:13.5px}
#workbench details.task-bento-module:not([open]):hover .task-bento-chevron{transform:translateX(2.5px);opacity:1;color:var(--ink-strong)}
#workbench .task-bento-copy{display:grid;gap:2.5px;min-width:0}
#workbench .task-bento-title{font-size:13.5px;font-weight:600;line-height:1.35;color:var(--ink-strong)}
#workbench .task-bento-desc{font-size:11.5px;line-height:1.4;color:var(--muted);overflow-wrap:anywhere}
#workbench details.task-bento-module[open]{position:relative;flex:1;display:block;border:0;border-radius:0;background:transparent;padding:0;overflow:visible}
#workbench details.task-bento-module[open] :is(.task-bento-card-head,.task-bento-copy){display:none}
#workbench details.task-bento-module[open]>summary.task-bento-trigger{display:flex;align-items:center;min-height:30px;width:fit-content;max-width:100%;padding:0;margin:0 0 12px;cursor:pointer}
#workbench #inspectionPanel[open]>summary.task-bento-trigger{max-width:calc(100% - 126px)}
#workbench .task-subview-bar{display:inline-flex;align-items:center;gap:8px;min-width:0}
#workbench .task-subview-back{
  display:inline-flex;align-items:center;gap:4px;padding:2px 6px 2px 0;margin-inline-start:-5.5px;border-radius:8px;min-width:0;
  color:var(--muted);transition:color 140ms ease
}
#workbench .task-subview-back .ui-icon{flex:none;width:15px;height:15px;stroke-width:1.75;transition:transform 160ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1)),color 140ms ease}
#workbench .task-subview-back:hover{color:var(--ink-strong)}
#workbench .task-subview-back:hover .ui-icon{transform:translateX(-2px);color:var(--ink-strong)}
#workbench .task-subview-heading{margin:0;font-size:15px;font-weight:600;letter-spacing:-.015em;line-height:1.35;color:var(--ink-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#workbench .task-subview-bar .task-subview-meta{margin-inline-start:0}
@media(prefers-reduced-motion:no-preference){
  #workbench details.task-bento-module[open]{animation:desk-subview-push 210ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1))}
  #workbench #tasksPanel.is-subview-returning>:not(.task-extensions),
  #workbench #tasksPanel.is-subview-returning .task-extensions{animation:desk-subview-pop 190ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1))}
}
@keyframes desk-subview-push{from{opacity:0;transform:translateX(14px)}to{opacity:1;transform:none}}
@keyframes desk-subview-pop{from{opacity:0;transform:translateX(-10px)}to{opacity:1;transform:none}}
:is(#inspectionPanel,#comparePanel) details{border:1px solid color-mix(in srgb,var(--border) 68%,transparent);border-radius:10px;background:light-dark(rgb(28 25 23 / 2.2%),rgb(255 248 238 / 3.2%));padding:0 10px}
:is(#inspectionPanel,#comparePanel) details[open]{padding-bottom:8px}
:is(#inspectionPanel,#comparePanel) details>summary{cursor:pointer;min-height:32px;padding:4px 0;color:var(--sidebar-muted);font-weight:500;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:7px;transition:color 140ms ease}
:is(#inspectionPanel,#comparePanel) details>summary:hover{color:var(--ink-strong)}
:is(#inspectionPanel,#comparePanel) details>summary::-webkit-details-marker{display:none}
:is(#inspectionPanel,#comparePanel) details>summary::after{content:"";flex:none;width:5.5px;height:5.5px;margin-inline-end:3px;border-right:1.45px solid currentColor;border-bottom:1.45px solid currentColor;opacity:.75;transform:rotate(-45deg);transition:transform 160ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1)),opacity 140ms ease}
:is(#inspectionPanel,#comparePanel) details>summary:hover::after{opacity:1}
:is(#inspectionPanel,#comparePanel) details[open]>summary::after{transform:rotate(45deg) translateY(-1px)}
:is(#inspectionPanel,#comparePanel) :is(.inspection-body,form,article){display:grid;gap:14px;min-width:0}
:is(#inspectionPanel,#comparePanel) .inspection-body{padding:0;grid-template-columns:minmax(0,1fr)}
:is(#inspectionPanel,#comparePanel) form{border:0;padding:0;border-radius:0;background:transparent;overflow-wrap:anywhere}
:is(#inspectionPanel,#comparePanel) article{border:1px solid var(--desk-card-border,var(--border));padding:13px 15px;border-radius:14px;background:var(--desk-card,var(--surface-raised));overflow-wrap:anywhere;gap:7px}
:is(#inspectionPanel,#comparePanel) article+article{margin-top:8px}
:is(#inspectionPanel,#comparePanel) small{display:block;font-size:11.5px;line-height:1.5;color:var(--sidebar-muted)}
:is(#inspectionPanel,#comparePanel) .inspection-footnote{padding:0 2px;font-size:11px;color:var(--faint)}
#inspectionPanel .inspection-toolbar{position:absolute;top:0;right:0;gap:6px}
@container (max-width:300px){
  #workbench #inspectionPanel[open]>summary.task-bento-trigger{max-width:100%}
  #inspectionPanel .inspection-toolbar{position:static;margin-inline-start:0}
}
#workbench #inspectionPanel .inspection-body:has(>#inspectionEmpty:not([hidden])),
#workbench #comparePanel .compare-body:has(>#compareEmpty:not([hidden])){
  display:flex;flex-direction:column;min-height:max(240px,calc(100dvh - 180px));gap:0
}
#workbench.has-desk-rail #inspectionPanel .inspection-body:has(>#inspectionEmpty:not([hidden])),
#workbench.has-desk-rail #comparePanel .compare-body:has(>#compareEmpty:not([hidden])){
  min-height:max(260px,calc(100dvh - 136px))
}
#inspectionPanel .inspection-empty:not([hidden]){
  display:flex;flex-direction:column;align-items:center;text-align:center;gap:0;
  margin:auto 0;padding:12px 16px 46px;border-radius:0;
  border:0;background:transparent
}
#inspectionPanel .inspection-empty-art{width:142px;height:auto;margin-bottom:14px;display:block;flex:none}
#inspectionPanel .inspection-empty-title{margin:0 0 5px;font-size:14px;font-weight:560;letter-spacing:.01em;line-height:1.4;color:var(--ink-strong)}
#inspectionPanel .inspection-empty-desc{margin:0;max-width:24em;white-space:pre-line;font-size:12px;line-height:1.65;color:var(--muted)}
#inspectionPanel:has(#inspectionEmpty:not([hidden])) .inspection-footnote{text-align:center;margin-top:0;padding:6px 0 2px}
#inspectionPanel .subview-icon-refresh,#comparePanel .compare-header-refresh{
  width:28px;height:28px;min-height:28px;padding:0;
  display:grid;place-items:center;border:0;border-radius:999px;background:transparent;color:var(--muted)
}
#inspectionPanel .subview-icon-refresh .ui-icon,#comparePanel .compare-header-refresh .ui-icon{width:14.5px;height:14.5px}
#inspectionPanel .subview-icon-refresh:hover:not(:disabled),#comparePanel .compare-header-refresh:hover:not(:disabled){
  background:light-dark(rgb(28 25 23 / 5%),rgb(255 248 238 / 8%));border-color:transparent;color:var(--ink-strong)
}
:is(#inspectionPanel,#comparePanel) .inspection-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
#inspectionPanel .inspection-tools.is-confirming{justify-content:flex-end;padding-top:8px;margin-top:2px;border-top:1px solid color-mix(in srgb,var(--danger) 20%,transparent)}
#inspectionPanel .inspection-confirm-label{margin-inline-end:auto;font-size:11.5px;font-weight:550;color:var(--desk-danger-ink)}
:is(#inspectionPanel,#comparePanel) button{appearance:none;border:1px solid light-dark(rgb(0 0 0 / 9%),rgb(255 255 255 / 12%));box-shadow:none;cursor:pointer;min-height:30px;height:30px;border-radius:999px;padding:0 13px;font:inherit;font-size:12px;font-weight:500;color:var(--ink-strong);background:var(--desk-card);transition:background-color 140ms ease,border-color 140ms ease,color 140ms ease,transform 130ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1))}
:is(#inspectionPanel,#comparePanel) button:hover:not(:disabled){background:var(--desk-card-hover);border-color:light-dark(rgb(0 0 0 / 16%),rgb(255 255 255 / 22%))}
:is(#inspectionPanel,#comparePanel) button:active:not(:disabled){transform:scale(.96)}
:is(#inspectionPanel,#comparePanel) button.is-danger:hover:not(:disabled){color:var(--danger);background:var(--danger-soft);border-color:color-mix(in srgb,var(--danger) 28%,transparent)}
#inspectionPanel button.is-danger-solid{border-color:transparent;background:var(--danger);color:#ffffff;font-weight:550}
#inspectionPanel button.is-danger-solid:hover:not(:disabled){background:color-mix(in srgb,var(--danger) 86%,#000000);border-color:transparent}
:is(#inspectionPanel,#comparePanel) form .inspection-tools{justify-content:flex-end;margin-top:2px}
:is(#inspectionPanel,#comparePanel) button[type=submit],:is(#inspectionPanel,#comparePanel) button.is-primary{border-color:light-dark(rgb(47 107 95 / 20%),rgb(122 179 167 / 26%));background:light-dark(rgb(47 107 95 / 10%),rgb(122 179 167 / 16%));color:var(--accent-strong);font-weight:550;height:30px;min-height:30px;padding:0 15px}
:is(#inspectionPanel,#comparePanel) button[type=submit]:hover:not(:disabled),:is(#inspectionPanel,#comparePanel) button.is-primary:hover:not(:disabled){background:light-dark(rgb(47 107 95 / 16%),rgb(122 179 167 / 24%));border-color:light-dark(rgb(47 107 95 / 30%),rgb(122 179 167 / 36%))}
:is(#inspectionPanel,#comparePanel) button[type=submit]:disabled,:is(#inspectionPanel,#comparePanel) button.is-primary:disabled{opacity:1;border-color:transparent;background:light-dark(#eceae5,#2a2723);color:light-dark(#9c968d,#746d64);cursor:default;transform:none}
:is(#inspectionPanel,#comparePanel) .compare-prompt-field{display:grid;gap:6px;min-width:0}
:is(#inspectionPanel,#comparePanel) .compare-field-label,#comparePanel legend{display:block;padding:0 2px;font-size:11.5px;font-weight:500;color:var(--muted)}
:is(#inspectionPanel,#comparePanel) textarea{box-sizing:border-box;min-width:0;width:100%;font:inherit;font-size:13px;line-height:1.58;padding:10px 13px;min-height:82px;resize:none;border-radius:13px;border:1px solid var(--desk-card-border);background-color:var(--desk-card);color:var(--ink-strong);transition:border-color 140ms ease,background-color 140ms ease}
:is(#inspectionPanel,#comparePanel) textarea::placeholder{color:var(--faint)}
:is(#inspectionPanel,#comparePanel) textarea:focus{outline:none;border-color:light-dark(rgb(0 0 0 / 24%),rgb(255 255 255 / 26%))}
:is(#inspectionPanel,#comparePanel) :is(input:not([type=checkbox]),select){box-sizing:border-box;min-width:0;font:inherit;font-size:12.5px;height:30px;line-height:1.2;padding:0 9px;border-radius:8px;border:1px solid light-dark(rgb(0 0 0 / 8.5%),rgb(255 255 255 / 11%));background-color:var(--desk-paper);color:var(--ink-strong);font-variant-numeric:tabular-nums;transition:border-color 140ms ease,background-color 140ms ease}
:is(#inspectionPanel,#comparePanel) input[type=number]::-webkit-inner-spin-button,:is(#inspectionPanel,#comparePanel) input[type=number]::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
:is(#inspectionPanel,#comparePanel) input[type=number]{-moz-appearance:textfield}
:is(#inspectionPanel,#comparePanel) select{appearance:none;-webkit-appearance:none;padding:0 24px 0 9px;cursor:pointer;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%237a736a' stroke-width='1.55' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E");background-position:right 7px center;background-size:12px 12px;background-repeat:no-repeat}
:root[data-theme="dark"] :is(#inspectionPanel,#comparePanel) select{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23a39b90' stroke-width='1.55' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E")}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) :is(#inspectionPanel,#comparePanel) select{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23a39b90' stroke-width='1.55' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E")}}
:is(#inspectionPanel,#comparePanel) :is(input:not([type=checkbox]),select):focus{outline:none;background-color:var(--surface-raised);border-color:light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 30%))}
#inspectionPanel .inspection-fields-card,#comparePanel .compare-options-card,#comparePanel #compareModels{
  display:grid;gap:0;border-radius:13px;border:1px solid var(--desk-card-border);background:var(--desk-card);overflow:hidden
}
#inspectionPanel .inspection-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:42px;padding:6px 13px;font-size:12.5px;font-weight:450;color:var(--ink)}
#inspectionPanel .inspection-row[hidden]{display:none}
#inspectionPanel .inspection-row+.inspection-row{border-top:1px solid light-dark(rgb(28 25 23 / 6%),rgb(255 248 238 / 7%))}
#inspectionPanel .inspection-row>span{flex:none;color:var(--ink)}
#inspectionPanel .inspection-row>:is(input,select){flex:0 1 auto;width:auto;min-width:84px;max-width:62%;text-align:right}
#inspectionPanel .inspection-row>input[type=datetime-local]{text-align:left;max-width:68%}
#inspectionPanel .inspection-row>select{text-align:left}
#inspectionPanel #inspectionModel{padding:0 2px;font-size:11px;color:var(--faint)}
@media (prefers-reduced-motion:reduce){#comparePanel #compareStatus[data-state=running]::before{animation:none}}
@media (pointer:coarse){:is(#inspectionPanel,#comparePanel) :is(button,input:not([type=checkbox]),select){min-height:40px;height:40px}}
:root:not([data-input-mode="pointer"]) :is(#inspectionPanel,#comparePanel) :focus-visible{outline:1.5px solid light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 32%));outline-offset:2px}
:root[data-input-mode="pointer"] :is(#inspectionPanel,#comparePanel) :focus-visible{outline:none}
:is(#inspectionPanel,#comparePanel) :is(#inspectionJobs,#inspectionNotice,.inspection-tools):empty{display:none}
:is(#inspectionPanel,#comparePanel)[aria-busy] button{opacity:.6}
#inspectionNotice,#compareStatus{color:var(--sidebar-ink);overflow-wrap:anywhere;white-space:pre-wrap}
#comparePanel :is(.compare-body,#compareResults){display:grid;gap:14px;grid-template-columns:minmax(0,1fr)}
#comparePanel .compare-body{padding:0}
#comparePanel :is(#compareResults,#compareStatus):empty{display:none}
#comparePanel #compareStatus{max-height:6em;overflow:auto;font-size:12px;line-height:1.5;color:var(--muted)}
#comparePanel #compareStatus[data-state=done]{padding:8px 12px;border-radius:11px;background:var(--desk-card);border:1px solid var(--desk-card-border);color:var(--ink)}
#comparePanel #compareStatus[data-state=running]{display:flex;align-items:center;gap:7px;color:var(--accent-strong);font-weight:500}
#comparePanel #compareStatus[data-state=running]::before{content:"";width:9px;height:9px;flex:none;border-radius:50%;border:1.6px solid color-mix(in srgb,var(--accent) 26%,transparent);border-top-color:var(--accent-strong);animation:spin 760ms linear infinite}
#comparePanel #compareStatus[data-state=failed]{color:var(--danger)}
#comparePanel fieldset{border:0;min-width:0;margin:0;padding:0;display:grid;gap:6px}
#comparePanel #compareModels>label{display:flex;gap:10px;align-items:center;min-height:42px;padding:6px 13px;color:var(--ink);font-size:12.5px;font-weight:450;cursor:pointer;overflow-wrap:anywhere;transition:color 130ms ease}
#comparePanel #compareModels>label+label{border-top:1px solid light-dark(rgb(28 25 23 / 6%),rgb(255 248 238 / 7%))}
#comparePanel #compareModels>label:hover{color:var(--ink-strong)}
#comparePanel #compareModels>label:has(input:checked) .compare-choice-name{color:var(--ink-strong);font-weight:520}
#comparePanel #compareModels>label:has(input:disabled){opacity:.48;cursor:default}
#comparePanel .compare-choice-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
#comparePanel .compare-choice-cost{flex:none;font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--muted)}
#comparePanel #compareModels input[type=checkbox]{
  appearance:none;-webkit-appearance:none;flex:none;width:16px;height:16px;margin:0;border-radius:999px;cursor:pointer;
  border:1.4px solid light-dark(rgb(28 25 23 / 24%),rgb(255 248 238 / 28%));background:transparent;
  transition:background-color 140ms ease,border-color 140ms ease,transform 130ms var(--ui-ease-spring,ease)
}
#comparePanel #compareModels input[type=checkbox]:checked{
  border-color:var(--accent-strong);
  background:var(--accent-strong) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23ffffff' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m2.6 6.2 2.2 2.2 4.6-4.8'/%3E%3C/svg%3E") center/11px 11px no-repeat
}
:root[data-theme="dark"] #comparePanel #compareModels input[type=checkbox]:checked{
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23102b24' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m2.6 6.2 2.2 2.2 4.6-4.8'/%3E%3C/svg%3E")
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) #comparePanel #compareModels input[type=checkbox]:checked{
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23102b24' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m2.6 6.2 2.2 2.2 4.6-4.8'/%3E%3C/svg%3E")
}}
#comparePanel .compare-options-card>label{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:42px;padding:6px 13px;font-size:12.5px;font-weight:450;color:var(--ink)}
#comparePanel .compare-options-card>label[hidden]{display:none}
#comparePanel .compare-options-card>label+label{border-top:1px solid light-dark(rgb(28 25 23 / 6%),rgb(255 248 238 / 7%))}
#comparePanel .compare-budget input{width:76px;text-align:right}
#comparePanel .compare-switch-row{cursor:pointer;transition:color 130ms ease}
#comparePanel .compare-switch-row:hover{color:var(--ink-strong)}
#comparePanel .compare-switch-row input[type=checkbox]{
  appearance:none;-webkit-appearance:none;position:relative;flex:none;width:34px;height:20px;margin:0;border:0;border-radius:999px;cursor:pointer;
  background:light-dark(rgb(28 25 23 / 15%),rgb(255 248 238 / 18%));
  transition:background-color 180ms var(--ui-ease-out,ease)
}
#comparePanel .compare-switch-row input[type=checkbox]::after{
  content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#ffffff;
  box-shadow:0 1px 2.5px rgba(0,0,0,.18);transition:transform 180ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1))
}
#comparePanel .compare-switch-row input[type=checkbox]:checked{background:var(--accent-strong)}
#comparePanel .compare-switch-row input[type=checkbox]:checked::after{transform:translateX(14px)}
#comparePanel .compare-actions{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding-top:2px}
#comparePanel #compareBasis{padding:0 2px;margin-top:-6px;font-size:11px;color:var(--faint)}
#comparePanel #compareCost{font-size:12px;font-weight:520;font-variant-numeric:tabular-nums;color:var(--muted)}
#comparePanel button:disabled:not([type=submit]){opacity:.48;cursor:default;transform:none}
:is(#comparePanel,#inspectionPanel) :is(.compare-card-head,.inspection-card-head){display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
:is(#comparePanel,#inspectionPanel) article strong{font-size:13px;font-weight:600;line-height:1.4;color:var(--ink-strong);min-width:0;overflow-wrap:anywhere}
.compare-status-pill{flex:none;display:inline-flex;align-items:center;padding:1.5px 7px;border-radius:999px;font-size:10.5px;font-weight:550;line-height:16px;white-space:nowrap;color:var(--muted);background:light-dark(rgb(0 0 0 / 5%),rgb(255 255 255 / 8%))}
.compare-status-pill.is-completed{color:var(--accent-strong);background:light-dark(rgb(47 107 95 / 10%),rgb(122 179 167 / 16%))}
.compare-status-pill.is-pending,.compare-status-pill.is-warning{color:var(--desk-warning-ink);background:light-dark(rgb(184 118 56 / 11%),rgb(226 177 112 / 15%))}
.compare-status-pill.is-failed{color:var(--desk-danger-ink);background:light-dark(rgb(184 68 66 / 10%),rgb(232 137 132 / 16%))}
.compare-card-meta{font-variant-numeric:tabular-nums;font-size:11px!important;color:var(--muted)!important}
#comparePanel article{min-width:0;grid-template-columns:minmax(0,1fr);align-content:start}
#comparePanel article p,#comparePanel article pre{max-height:40vh;overflow:auto;scrollbar-width:none;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.65;margin:4px 0;padding:0;font-size:13px;color:var(--ink)}
#comparePanel article p::-webkit-scrollbar,#comparePanel article pre::-webkit-scrollbar{display:none;width:0;height:0}
#comparePanel article pre{font-family:var(--font-mono);font-size:11px;padding:8px 10px;border-radius:9px;border:1px solid var(--border);background:var(--desk-paper)}
#comparePanel .compare-card-actions{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;padding-top:6px;margin-top:2px;border-top:1px solid color-mix(in srgb,var(--border) 62%,transparent)}
#comparePanel .compare-card-actions button.is-primary{color:var(--accent-strong);background:light-dark(rgb(47 107 95 / 9%),rgb(122 179 167 / 16%));border-color:light-dark(rgb(47 107 95 / 18%),rgb(122 179 167 / 24%))}
#comparePanel .compare-card-actions button.is-primary:hover:not(:disabled){background:light-dark(rgb(47 107 95 / 15%),rgb(122 179 167 / 24%));border-color:light-dark(rgb(47 107 95 / 26%),rgb(122 179 167 / 34%))}
#comparePanel .compare-confirm{margin-top:5px;font-size:12px}
#comparePanel .compare-confirm summary{color:var(--accent-strong);font-weight:550;cursor:pointer;padding:5px 0}
#comparePanel .compare-confirm small{display:block;color:var(--muted);line-height:1.55;margin:2px 0 8px;overflow-wrap:anywhere}
#comparePanel .compare-confirm button{font-weight:550;color:var(--accent-strong)}
#comparePanel .compare-body>button{justify-self:start}
#comparePanel .compare-header-refresh{
  position:absolute;top:1px;right:-6px
}
#comparePanel .compare-empty-card:not([hidden]){
  display:flex;flex-direction:column;align-items:center;text-align:center;gap:0;
  margin:auto 0;padding:12px 16px 52px;border-radius:0;
  background:transparent;border:0
}
#comparePanel .compare-empty-art{width:152px;height:auto;margin-bottom:14px;display:block;flex:none}
#comparePanel .compare-empty-title{margin:0 0 5px;font-size:14px;font-weight:560;letter-spacing:.01em;line-height:1.4;color:var(--ink-strong)}
#comparePanel .compare-empty-desc{margin:0 0 20px;max-width:25em;white-space:pre-line;font-size:12px;line-height:1.65;color:var(--muted)}
#comparePanel .compare-empty-actions{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px}
#comparePanel .compare-empty-actions[hidden]{display:none}
#comparePanel .compare-empty-actions button{display:inline-flex;align-items:center;justify-content:center;gap:6px;margin-top:0}
#comparePanel .compare-empty-actions button .ui-icon{width:14px;height:14px;flex:none;color:var(--muted);transition:color 140ms ease}
#comparePanel .compare-empty-actions button.compare-empty-pill{
  padding:0 14px 0 12px;background:var(--desk-card);color:var(--ink-strong);
  border-color:light-dark(rgb(28 25 23 / 10%),rgb(255 248 238 / 12%))
}
#comparePanel .compare-empty-actions button.compare-empty-pill:hover:not(:disabled){
  background:var(--desk-card-hover);border-color:light-dark(rgb(28 25 23 / 18%),rgb(255 248 238 / 22%))
}
#comparePanel .compare-empty-actions button.compare-empty-pill:hover:not(:disabled) .ui-icon{color:var(--ink-strong)}
#comparePanel .compare-empty-actions button.is-copied,#comparePanel .compare-empty-actions button.is-copied .ui-icon{color:var(--accent-strong);border-color:color-mix(in srgb,var(--accent-strong) 26%,transparent)}
#comparePanel #compareResults{grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr))}
#workbench .task-actions .section-heading{margin-bottom:10px}
#workbench .task-action-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));gap:9px}
#workbench .task-action-card{
  display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:76px;
  padding:10px 10px 10px 16px;margin:0;text-align:start;white-space:normal;overflow-wrap:anywhere;color:var(--ink);
  transition:border-color 150ms ease,transform 170ms var(--ui-ease-spring,cubic-bezier(0.22,1,0.36,1)),background-color 150ms ease
}
#workbench .task-action-card.is-primary,#reviewPresets [data-review-preset="comprehensive"]{--desk-action-tint:#d98b32}
#workbench :is(.task-action-card,#reviewPresets [data-review-preset="comprehensive"]){
  --wash:var(--desk-action-tint,#3f7d70);
  border:1px solid var(--desk-card-border);border-radius:14px;
  background:
    radial-gradient(ellipse 140px 110px at 92% 50%,light-dark(color-mix(in srgb,var(--wash) 7.5%,transparent),color-mix(in srgb,var(--wash) 14%,transparent)),transparent 78%),
    var(--desk-card);
  box-shadow:none;
  transition:border-color 150ms ease,transform 170ms var(--ui-ease-spring,cubic-bezier(0.22,1,0.36,1)),background-color 150ms ease
}
#workbench :is(.task-action-card,#reviewPresets [data-review-preset="comprehensive"]):enabled:hover{
  background:
    radial-gradient(ellipse 160px 120px at 92% 50%,light-dark(color-mix(in srgb,var(--wash) 13%,transparent),color-mix(in srgb,var(--wash) 20%,transparent)),transparent 78%),
    var(--desk-card-hover);
  border-color:color-mix(in srgb,var(--wash) 34%,var(--desk-card-border));
  transform:scale(1.012);
  box-shadow:none
}
#workbench :is(.task-action-card,#reviewPresets [data-review-preset="comprehensive"]):enabled:active{
  transform:scale(0.988);
  box-shadow:none
}
@media(prefers-reduced-motion:no-preference){
  #workbench :is(.task-illustration,.review-illustration){transition:scale .22s var(--ui-ease-out)}
  #workbench :is(.task-action-card,#reviewPresets button):enabled:hover :is(.task-illustration,.review-illustration){scale:1.05}
  #workbench :is(.task-action-card strong,#reviewPresets span) .ui-icon{transition:transform .16s var(--ui-ease-out)}
  #workbench :is(.task-action-card,#reviewPresets button):enabled:hover :is(strong,span) .ui-icon{transform:translateX(3px)}
}
#workbench .task-action-card>span{display:grid;min-width:0;gap:3px}
#workbench .task-action-card strong{display:flex;align-items:center;gap:5px;font-size:14px;font-weight:600;color:var(--ink-strong);line-height:1.35}
#workbench .task-action-card .ui-icon{width:13.5px;height:13.5px;flex:none;color:var(--muted)}
#workbench .task-action-card small{color:var(--muted);font-size:12px;line-height:1.45}
#workbench .task-illustration{width:min(26%,84px);flex:none;opacity:.92}
@container (max-width:345px) {
  #workbench .task-illustration{width:27%}
  #workbench .task-action-card{padding-inline:14px 6px}
}
.desk-button:hover,.desk-tasks button:hover{background:light-dark(rgb(28 25 23 / 3.2%),rgb(255 248 238 / 5%))}
.desk-button[aria-pressed=true]{background:light-dark(rgb(28 25 23 / 5.5%),rgb(255 248 238 / 8%))}
:root:not([data-input-mode="pointer"]) :is(#workbench .task-action-card,#workbench .review-preset-grid button,.desk-button,.desk-tasks button):focus-visible{outline:none;box-shadow:var(--ui-focus-ring,0 0 0 1.5px var(--accent-glow))}
:root[data-input-mode="pointer"] :is(#workbench .task-action-card,#workbench .review-preset-grid button,.desk-button,.desk-tasks button):focus-visible{outline:none;box-shadow:none}
#workbench #changesList>.review-empty:only-child{background:none;text-align:start;padding:6px 0 2px;display:flex;align-items:center;gap:12px}
#workbench .review-empty .change-tray{width:52px;flex:none}
#workbench .review-launcher{border-top:1px solid var(--border);padding:16px 0 0}
#workbench .review-launcher .section-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}
#workbench .review-launcher .section-heading>span{background:none;color:var(--muted);font-size:11.5px;font-weight:400;padding:0}
#workbench .detail-section:has(:is(#agentRunList,#planReview,#toolHistory)>.review-empty:only-child){display:none}
#workbench #planReview{display:grid;gap:0}
#workbench #planReview .review-row{position:relative;padding:9px 0;font-size:12px}
#planReview .review-row:not(:last-child)::before{content:"";position:absolute;top:25px;left:7px;height:calc(100% - 14px);width:1px;background:var(--border-strong)}
#planReview .review-marker{line-height:1;display:grid;place-items:center;width:15px;height:15px;border-radius:50%;color:var(--faint)}
#planReview .is-completed .review-marker{background:var(--accent);color:var(--canvas);font-size:10px}
#planReview .is-in_progress .review-marker{font-size:0;border:1px solid var(--accent)}
#planReview .is-in_progress .review-marker::after{content:"";width:7px;height:7px;border-radius:50%;background:var(--accent)}
#planReview .review-text{white-space:normal;overflow-wrap:anywhere}
#workbench :is(.section-heading h3,.desk-heading){color:var(--sidebar-muted);font-size:12px;font-weight:500;line-height:1.65;margin:0}
#workbench .desk-disclosure-icon{flex:none;width:24px;height:24px;border-radius:7px;display:grid;place-items:center;color:var(--muted);background:light-dark(rgb(28 25 23 / 4.5%),rgb(255 248 238 / 6.5%));transition:background-color 140ms ease,color 140ms ease}
#workbench .desk-disclosure-icon .ui-icon{width:14px;height:14px;stroke-width:1.75}
#workbench .desk-disclosure-chevron{flex:none;width:22px;height:22px;border-radius:999px;display:grid;place-items:center;color:var(--muted);transition:background-color 140ms ease,color 140ms ease,transform 170ms var(--ui-ease-spring,cubic-bezier(.22,1,.36,1))}
#workbench .desk-disclosure-chevron .ui-icon{width:13.5px;height:13.5px}
#workbench.has-desk-rail :is(.desk-bar,.changes-summary-section>.section-heading) :is(.desk-heading,h3){
  font-size:13.5px;font-weight:600;color:var(--ink-strong)
}
#workbench summary{cursor:pointer}
#workbench #verificationTab{list-style:none;display:flex;align-items:center;gap:9px;min-height:40px;padding:8px 11px 8px 12px;color:var(--ink);font-size:12.5px;font-weight:550;line-height:1.4;margin:0;transition:background-color 140ms ease,color 140ms ease}
#workbench #verificationTab::-webkit-details-marker{display:none}
#workbench #verificationTab:hover{background:light-dark(rgb(28 25 23 / 2.8%),rgb(255 248 238 / 4%));color:var(--ink-strong)}
#workbench #verificationTab:hover .desk-disclosure-chevron{background:light-dark(rgb(28 25 23 / 5%),rgb(255 248 238 / 8%));color:var(--ink-strong)}
#workbench #verificationGroup[open]>#verificationTab{border-bottom:1px solid color-mix(in srgb,var(--border) 68%,transparent);color:var(--ink-strong)}
#workbench #verificationGroup[open]>#verificationTab .desk-disclosure-icon{color:var(--accent-strong);background:light-dark(rgb(47 107 95 / 10%),rgb(122 179 167 / 16%))}
#workbench #verificationGroup[open]>#verificationTab .desk-disclosure-chevron{transform:rotate(90deg);color:var(--ink-strong)}
:root:not([data-input-mode="pointer"]) #workbench #verificationTab:focus-visible{outline:1.5px solid light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 32%));outline-offset:-2px}
:root[data-input-mode="pointer"] #workbench #verificationTab:focus-visible{outline:none}
#verificationCount{margin-inline-start:auto;padding:1.5px 7.5px;border-radius:999px;background:color-mix(in srgb,var(--ink) 5%,transparent);font:550 11px/16px var(--font-sans,system-ui);font-variant-numeric:tabular-nums;color:var(--muted)}
:root[data-theme="dark"] #verificationCount{background:color-mix(in srgb,#fff 7%,transparent)}
#workbench :is(#changeCount,.desk-count){font:500 11px var(--font-sans,system-ui);font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--muted)}
.desk-heading>.desk-count{margin-inline-start:7px}
#verificationPanel{margin:0;padding:10px 12px 12px}
@media(prefers-reduced-motion:no-preference){#workbench #verificationGroup[open]>#verificationPanel{animation:desk-disclosure-fade 160ms ease-out}}
@keyframes desk-disclosure-fade{from{opacity:0}to{opacity:1}}
.desk-surface,.desk-menu{font-size:12.5px;line-height:1.6;overflow-wrap:anywhere}
.desk-line,.desk-tasks{display:flex;align-items:center;gap:6px;justify-content:space-between;min-width:0}
.desk-line>*,.desk-button>*{min-width:0}
.desk-line small,.desk-surface small,.desk-hint{color:var(--muted);font-size:11.5px}
.desk-button,.desk-tasks button{display:inline-flex;align-items:center;gap:7px;min-height:30px;min-width:0;border:none;background:none;border-radius:8px;color:var(--ink);font:inherit;padding:5px 7px;text-align:left;cursor:pointer}
.desk-button>.ui-icon,.desk-tasks .ui-icon{width:15px;height:15px;flex:none;color:var(--muted)}
.desk-button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk-button small{margin-left:auto;flex:none;color:var(--accent)}
.desk-context-row>.desk-button:first-child{flex:1}
#workbench #contextPanel{gap:12px}
#contextPanel>.desk-line:has(>.desk-heading),#contextPanel>.desk-section-bar{margin-top:4px}
#contextPanel>:is(.desk-bar,.desk-section-bar) button{background:var(--desk-card);border:1px solid light-dark(rgb(0 0 0 / 9%),rgb(255 255 255 / 12%));border-radius:999px;min-height:var(--ui-h-sm);height:var(--ui-h-sm);padding:0 12px 0 9px;gap:5px;font-size:12px;font-weight:500;box-shadow:none;color:var(--ink-strong);transition:background-color .14s ease,border-color .14s ease,transform .13s var(--ui-ease-spring,ease)}
#contextPanel>:is(.desk-bar,.desk-section-bar) button>.ui-icon{width:14px;height:14px;color:var(--muted)}
#contextPanel>:is(.desk-bar,.desk-section-bar) button:hover{background:var(--desk-card-hover);border-color:light-dark(rgb(0 0 0 / 16%),rgb(255 255 255 / 22%))}
#contextPanel>:is(.desk-bar,.desk-section-bar) button:active{transform:scale(.97)}
#contextPanel>.desk-heading{margin-top:12px}
#contextPanel>p{margin:0}
#contextPanel>p:not(.desk-hint){padding:11px 13px;border-radius:var(--ui-radius-md,14px);background:var(--desk-card,var(--surface-raised));border:1px solid var(--desk-card-border,color-mix(in srgb,var(--border) 72%,transparent));line-height:1.65;box-shadow:none}
.desk-shelf,.desk-card-group{background:var(--desk-card);border:1px solid var(--desk-card-border);border-radius:14px;box-shadow:none;overflow:hidden}
.desk-shelf-head{padding:9px 14px;border-bottom:1px solid light-dark(rgb(28 25 23 / 6%),rgb(255 248 238 / 7%));background:transparent}
.desk-shelf-head :is(.desk-count,.desk-shelf-count){font:500 11px/16px var(--font-sans,system-ui);font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--muted);padding:1px 7px;border-radius:999px;background:color-mix(in srgb,var(--ink) 5%,transparent)}
:root[data-theme="dark"] .desk-shelf-head :is(.desk-count,.desk-shelf-count){background:color-mix(in srgb,#fff 7%,transparent)}
.desk-shelf .desk-tree{padding:6px}
.desk-shelf .desk-tree>.desk-hint{padding:22px 14px;background:transparent;border-radius:0}
.desk-memory-entry{padding:10px 14px;font-size:12.5px;line-height:1.6;color:var(--ink)}
.desk-memory-entry+.desk-memory-entry{border-top:1px solid color-mix(in srgb,var(--border) 62%,transparent)}
.desk-card-group{padding:4px;display:grid;gap:2px}
#contextPanel .desk-context-row{gap:4px;padding:3px 6px;border-radius:10px;transition:background-color .15s var(--ui-ease-out,ease)}
#contextPanel .desk-context-row:hover{background:light-dark(rgb(28 25 23 / 3.2%),rgb(255 248 238 / 5%))}
.desk-format{flex:none;display:grid;place-items:center;width:34px;min-height:21px;border-radius:6px;font:600 10px var(--font-mono);letter-spacing:-.2px;color:var(--muted);background:color-mix(in srgb,currentColor 9%,transparent)}
.desk-format[data-kind=warm]{color:light-dark(#a34725,#f19272)}
.desk-format[data-kind=media]{color:light-dark(#77449c,#ca9bec)}
.desk-format[data-kind=cool]{color:light-dark(#285f9c,#84b9f1)}
.desk-format[data-kind=green]{color:var(--accent-strong)}
.desk-tree{display:grid;gap:2px}
.desk-tree .desk-file{position:relative;min-height:36px;font-size:13px;gap:10px;padding-inline:10px;border-radius:9px}
.desk-tree .desk-file[data-depth]:not([data-depth="0"])::before{content:"";position:absolute;left:calc(var(--desk-depth,0) * 14px + 2px);top:4px;bottom:4px;width:1px;background:color-mix(in srgb,var(--border-strong) 55%,transparent);pointer-events:none}
.desk-tree .desk-file[aria-expanded]{font-weight:500;color:var(--ink-strong)}
.desk-tree .desk-file>.ui-icon{width:17px;height:17px;margin-inline:4px 2px;color:var(--accent)}
.desk-path{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:var(--muted)}
.desk-tree .desk-file small:not(.desk-folder-change),.desk-context-row .desk-button small{font-size:10.5px;font-weight:550;padding:1px 7px;border-radius:999px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--accent-strong);line-height:16px}
.desk-tree>.desk-hint{padding:16px 14px;text-align:center;border-radius:14px;background:color-mix(in srgb,var(--ink) 2.6%,transparent)}
:root[data-theme="dark"] .desk-tree>.desk-hint{background:color-mix(in srgb,#fff 3.5%,transparent)}
#contextPanel>.desk-hint{padding:15px 16px;text-align:center;border-radius:13px;border:1px dashed light-dark(rgb(28 25 23 / 11%),rgb(255 248 238 / 13%));background:transparent;line-height:1.58;color:var(--muted);font-size:12px}
#contextPanel>.desk-section-bar{margin-top:6px;padding-top:14px;border-top:1px solid light-dark(rgb(28 25 23 / 6.5%),rgb(255 248 238 / 8%))}
#filesPanel>.desk-bar>.desk-button{height:var(--ui-h-md,30px);min-height:var(--ui-h-md,30px);padding:0 10px;border-radius:var(--ui-radius-sm,10px);font-size:12px;color:var(--muted)}
#filesPanel>.desk-bar>.desk-button:hover{color:var(--ink)}
:is(.desk-surface,.change-card) .desk-icon{flex:none;gap:0;padding:5px;width:var(--ui-h-sm,28px);min-height:var(--ui-h-sm,28px);border-radius:8px;justify-content:center}
:is(.desk-surface,.change-card) .desk-icon span{display:none}
.desk-context-row .desk-icon[aria-pressed=true] .ui-icon{color:var(--accent)}
.desk-line .desk-button:last-child{flex-shrink:0}
.desk-tree .desk-file,.desk-menu .desk-button{width:100%}
.desk-search-field{position:relative;display:flex;flex:1;min-width:0;align-items:center;color:var(--muted)}
.desk-search-field[hidden],.desk-search-field:has(>input[hidden]){display:none}
.desk-search-field>.ui-icon{position:absolute;inset-inline-start:10px;width:15px;height:15px;pointer-events:none}
.desk-search-field:focus-within{color:var(--accent-strong)}
.desk-search{
  background:var(--desk-card);border:1px solid var(--border);border-radius:var(--ui-radius-sm);color:var(--ink);
  flex:1;min-width:0;height:var(--ui-h-md);min-height:var(--ui-h-md);padding:0 10px;padding-inline-start:31px;font:inherit;font-size:12.5px;
  box-shadow:var(--field-well)
}
.desk-search::placeholder{color:var(--muted);opacity:.9}
.desk-search:focus-visible{outline:none;border-color:var(--field-edge);box-shadow:var(--field-focus)}
.desk-menu{position:fixed;z-index:500;padding:5px;background:light-dark(rgb(255 255 255 / 96%),rgb(30 27 24 / 96%));backdrop-filter:blur(18px) saturate(1.18);-webkit-backdrop-filter:blur(18px) saturate(1.18);box-shadow:0 4px 16px light-dark(rgb(0 0 0 / 5.5%),rgb(0 0 0 / 32%));border-radius:var(--ui-radius-md,14px);border:1px solid light-dark(rgb(0 0 0 / 9%),rgb(255 255 255 / 12%));min-width:162px}
.desk-tasks{justify-content:start;font-size:12px;margin-bottom:6px}
.desk-surface progress{width:100%;accent-color:var(--accent);height:6px}
#workbench .desk-surface .code-block{--code:light-dark(#f7f7f6,#1c1b1a);--code-ink:var(--ink-strong);border:1px solid light-dark(rgb(0 0 0 / 7.5%),rgb(255 255 255 / 9%));box-shadow:none;border-radius:12px;background:var(--code);overflow:hidden}
#workbench :is(.desk-visual,.desk-document)>.code-block{margin:0}
:root[data-theme="dark"] #workbench .desk-surface .code-block{box-shadow:none}
.desk-surface .code-header{background:light-dark(#f2f2f0,#22201e);padding:6px 12px;border-bottom:1px solid light-dark(rgb(0 0 0 / 6%),rgb(255 255 255 / 7.5%))}
.desk-surface .code-lines{padding-block:10px}
.desk-surface .code-block.is-shell .code-line{padding-left:0}
.desk-document img{display:block;max-width:100%;max-height:60vh;margin:auto;object-fit:contain}
.desk-document,.desk-document .code-block,.desk-surface details{min-width:0;max-width:100%}
.desk-surface pre,.desk-source,.desk-markdown{white-space:pre-wrap;user-select:text;-webkit-user-select:text;overflow:auto;max-width:100%}
.desk-surface p{margin:0}
.desk-markdown{font-size:13px;line-height:1.75;white-space:normal;padding:14px 16px;border-radius:var(--ui-radius-md,14px);background:var(--surface-raised);border:1px solid color-mix(in srgb,var(--border) 76%,transparent)}
.desk-markdown :is(h1,h2,h3){font-size:1.15em;margin:12px 0 5px}
.desk-markdown :is(h1,h2,h3):first-child{margin-top:0}
#workbench #terminalPanel{--desk-inset:16px;gap:14px;padding:10px var(--desk-inset) 16px;background:var(--desk-paper)}
#workbench.has-desk-rail #terminalPanel{padding-top:0}
#workbench #terminalPanel #shellActions{background:var(--desk-toolbar)}
.desk-prompt{display:flex;align-items:center;color:var(--muted)}
.desk-prompt .ui-icon{width:16px;height:16px}
#shellActions .desk-shell-tabs:has(.desk-prompt){gap:8px;overflow:hidden}
#shellActions .desk-shell-tabs:has(.desk-prompt)+button{color:var(--ink-strong);background:light-dark(#ffffff,#25221f);border:1px solid light-dark(rgb(0 0 0 / 10%),rgb(255 255 255 / 12%));border-radius:8px;padding:0 11px;min-height:var(--ui-h-sm);height:var(--ui-h-sm);font-size:12px;font-weight:400;gap:5px;box-shadow:none;transition:background-color .14s ease,border-color .14s ease,transform .13s var(--ui-ease-spring,ease)}
#shellActions .desk-shell-tabs:has(.desk-prompt)+button:hover{background:light-dark(#f2f2f0,#2f2b27);border-color:light-dark(rgb(0 0 0 / 18%),rgb(255 255 255 / 22%));color:var(--ink-strong)}
#shellActions .desk-shell-tabs:has(.desk-prompt)+button:active{transform:scale(.97)}
#shellActions .desk-shell-tabs:has(.desk-prompt)+button .ui-icon{color:var(--muted)}
#workbench #shellActions .desk-heading{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ink-strong);font-size:13px}
#shellActions .desk-shell-tab [aria-pressed=true] .ui-icon{color:var(--accent)}
#shellActions .desk-shell-tab [aria-pressed]{font-family:var(--font-mono)}
#shellActions .desk-button[aria-pressed] .ui-icon{width:14px;height:14px}
#shellActions .desk-shell-tab:has([aria-pressed=true]){background:light-dark(#ffffff,#2b2723);border-color:light-dark(rgb(0 0 0 / 8%),rgb(255 255 255 / 10%));box-shadow:none}
#shellActions{justify-content:flex-start;gap:4px}
.desk-shell-tabs{display:flex;align-items:center;flex:1;gap:4px;overflow-x:auto;scrollbar-width:none}
.desk-shell-tab{display:flex;flex:none;align-items:center;border:1px solid transparent;border-radius:var(--ui-radius-sm);gap:1px;padding-right:5px;transition:background-color .15s var(--ui-ease-out,ease),border-color .15s var(--ui-ease-out,ease),box-shadow .18s var(--ui-ease-out,ease)}
.desk-shell-tab:hover:not(:has([aria-pressed=true])){background:var(--surface-hover)}
.desk-shell-tab .desk-button[aria-pressed]{background:none;color:var(--sidebar-muted);font-size:12px;padding:0 4px 0 10px;min-height:var(--ui-h-sm,28px);height:var(--ui-h-sm,28px)}
.desk-shell-tab .desk-button[aria-pressed=true]{color:var(--sidebar-ink);font-weight:500}
.desk-shell-tab .desk-icon{width:18px;min-height:18px;height:18px;padding:0;border-radius:999px;opacity:0}
.desk-shell-tab .desk-icon>.ui-icon{width:11px;height:11px}
.desk-shell-tab:has([aria-pressed=true]) .desk-icon{opacity:.72}
.desk-shell-tab:hover .desk-icon,.desk-shell-tab:focus-within .desk-icon{opacity:1}
#shellView{min-height:148px;padding:10px 12px;border-radius:16px;border:1px solid var(--desk-card-border,color-mix(in srgb,var(--border) 74%,transparent));box-shadow:none;overflow:hidden;background:var(--canvas)}
:root[data-theme="dark"] #shellView{box-shadow:none}
#shellView>div{height:100%}
#shellView :is(.xterm,.xterm-viewport){background-color:var(--canvas)}
#shellView .xterm-viewport{scrollbar-width:none}
#shellView .xterm-viewport::-webkit-scrollbar{display:none;width:0;height:0}
#shellAgent .desk-line{min-height:30px;gap:9px}
#shellAgent .desk-line::before{content:"❯";flex:none;color:var(--faint);font:12px var(--font-mono)}
#shellAgent .desk-line .desk-command{flex:1}
#shellAgent .desk-line small{display:inline-flex;align-items:center;gap:5px;flex:none;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:550;line-height:16px;background:color-mix(in srgb,var(--ink) 5%,transparent);color:var(--muted)}
#shellAgent [data-status=success] small{color:var(--accent-strong);background:color-mix(in srgb,var(--accent) 11%,transparent)}
#shellAgent :is([data-status=failed],[data-status=error],[data-status=denied]) small{color:var(--desk-danger-ink);background:color-mix(in srgb,var(--danger) 11%,transparent)}
.desk-port::before{content:"";width:14px;height:14px;flex:none;background:var(--accent-strong);-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='8' cy='8' r='6'/%3E%3Cpath d='M2.2 8h11.6M8 2a9.5 9.5 0 0 1 0 12M8 2a9.5 9.5 0 0 0 0 12'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='8' cy='8' r='6'/%3E%3Cpath d='M2.2 8h11.6M8 2a9.5 9.5 0 0 1 0 12M8 2a9.5 9.5 0 0 0 0 12'/%3E%3C/svg%3E") center/contain no-repeat}
#terminalPanel .desk-command{white-space:pre-wrap;font:12px/1.65 var(--font-mono);color:var(--sidebar-ink);margin:0;padding:0;overflow-wrap:anywhere;background:none}
#workbench #terminalPanel>:not(#shellActions) .desk-heading{font-size:11.5px;font-weight:500}
#terminalPanel :is(#shellAgent,#shellPorts,#shellJobs):not(:empty){display:grid;gap:6px;max-height:25vh;overflow:auto}
#terminalPanel :is(#shellView:not([hidden]),#shellAgent:not(:empty),#shellJobs:not(:empty))~:is(#shellAgent,#shellJobs,#shellPorts):not(:empty){border-top:0;padding-top:2px}
#shellPorts:not(:empty){padding:12px 14px;border-radius:14px;background:var(--desk-card);border:1px solid var(--desk-card-border);box-shadow:none}
:root[data-theme="dark"] #shellPorts:not(:empty){box-shadow:none}
#shellPorts .desk-port{width:100%;font:12px var(--font-mono);padding:6px 0;gap:9px}
#shellPorts .desk-port .ui-icon{order:1;margin-left:auto;width:13px;height:13px;margin-right:7px;color:var(--muted)}
#shellPorts .desk-port:hover{background:color-mix(in srgb,var(--accent) 8.5%,transparent);border-color:color-mix(in srgb,var(--accent) 22%,transparent);color:var(--accent-strong)}
#terminalPanel :is(#shellJobs,#shellAgent):empty{display:none}
#workbench #terminalPanel #shellView{flex:1 1 auto;height:clamp(180px,36vh,560px)}
#shellPorts>.desk-line .desk-hint{margin-left:auto;text-align:right}
#shellPorts>.desk-line{min-height:26px}
#shellPorts>.desk-button:hover{background:var(--surface-hover)}
.message.assistant .rich-text code[role=button]{color:var(--accent-strong);cursor:pointer;text-decoration:none;transition:background-color .14s ease,color .14s ease}
.message.assistant .rich-text code[role=button]:hover{text-decoration:none;background:light-dark(rgb(47 107 95 / 10%),rgb(122 179 167 / 15%))}
.message.assistant .rich-text code[role=button]:active{background:light-dark(rgb(47 107 95 / 16%),rgb(122 179 167 / 22%))}
:root:not([data-input-mode="pointer"]) .message.assistant .rich-text code[role=button]:focus-visible{outline:none;box-shadow:0 0 0 1.5px light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 32%))}
:root[data-input-mode="pointer"] .message.assistant .rich-text code[role=button]:focus-visible{outline:none;box-shadow:none}
#workbench .desk-open-document{margin-inline:auto;flex:none;font:500 11.5px var(--font-sans,system-ui);color:var(--muted);gap:5px;transition:color 140ms ease,background-color 140ms ease}
#workbench .desk-open-document :is(span,.ui-icon){color:inherit;font:inherit}
#workbench .desk-open-document:hover{color:var(--ink-strong);background:var(--surface-hover)}
#workbench summary .desk-open-document{margin:0 0 0 auto;border-radius:999px}
#workbench summary .desk-open-document:hover{background:transparent;color:var(--ink-strong)}
#workbench .change-actions{align-items:center;flex-wrap:wrap;padding:8px 12px;gap:6px;background:transparent;border-top:1px solid color-mix(in srgb,var(--border) 68%,transparent)}
#workbench .change-actions :is(.change-restore,.change-copy),#workbench .checkpoint-rewind{height:var(--ui-h-sm,28px);min-height:var(--ui-h-sm,28px);padding:0 11px;border-radius:var(--ui-radius-pill,999px);border:1px solid var(--border);background:var(--surface-raised);color:var(--ink);font-size:11.5px;font-weight:450;box-shadow:none;transition:background-color 140ms ease,border-color 140ms ease,color 140ms ease,transform 130ms var(--ui-ease-spring,ease)}
#workbench .change-actions :is(.change-restore,.change-copy):hover,#workbench .checkpoint-rewind:hover{background:var(--surface-hover);border-color:var(--border-strong);color:var(--ink-strong)}
#workbench .change-actions :is(.change-restore,.change-copy):active:not(:disabled),#workbench .checkpoint-rewind:active:not(:disabled){transform:scale(.97)}
#workbench .change-diff{display:block;padding:8px 0;background:color-mix(in srgb,var(--canvas) 75%,var(--surface-subtle));scrollbar-width:none}
#workbench .change-diff::-webkit-scrollbar{display:none;width:0;height:0}
#workbench .change-diff-code{display:block;min-width:100%;width:max-content;font:inherit}
#workbench .change-diff-line{width:100%;min-width:100%;padding:1px 14px;line-height:1.6}
#workbench .change-file{min-width:0;display:grid;gap:5px;padding-block:10px}
#workbench .change-file strong{font:500 12px/1.4 var(--font-sans,system-ui);color:var(--ink-strong);white-space:nowrap;text-overflow:ellipsis}
#workbench .change-file .change-summary-meta{display:inline-flex;align-items:center;gap:6px;margin:0;font-size:11.5px;line-height:1.4;color:var(--muted);font-variant-numeric:tabular-nums}
#workbench .change-diff-stats{display:inline-flex;align-items:center;gap:5px;font-style:normal}
#workbench .change-diff-stats :is(ins,del){text-decoration:none;font-variant-numeric:tabular-nums;font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:999px;line-height:15px}
#workbench .change-diff-stats ins{color:var(--accent-strong);background:color-mix(in srgb,var(--accent) 11%,transparent)}
#workbench .change-diff-stats del{color:var(--desk-danger-ink);background:color-mix(in srgb,var(--danger) 11%,transparent)}
#workbench .review-empty{padding:16px 14px;text-align:center;border-radius:var(--ui-radius-md,14px);background:color-mix(in srgb,var(--ink) 2.6%,transparent);color:var(--muted)}
:root[data-theme="dark"] #workbench .review-empty{background:color-mix(in srgb,#fff 3.5%,transparent)}
#workbench :is(.checkpoint-row,.verification-row){padding:10px 12px;border-radius:var(--ui-radius-md,14px);border-color:color-mix(in srgb,var(--border) 76%,transparent);box-shadow:none}
#browserPreviewPanel:has(>.desk-browser-document)>:not(.desk-browser-document){display:none!important}
.desk-browser-document{display:flex;flex:1;flex-direction:column;gap:12px;min-height:0;min-width:0;padding:12px 16px 14px;overflow:auto;background:var(--desk-surface,var(--sidebar));font-size:12px}
@media(prefers-reduced-motion:no-preference){
  .desk-browser-document{animation:desk-settle .18s var(--ui-ease-spring,cubic-bezier(.22,1,.36,1))}
}
.desk-browser-document>.desk-line:first-child{padding-bottom:6px;border-bottom:1px solid color-mix(in srgb,var(--border) 68%,transparent)}
#workbench.has-desk-rail .desk-browser-document>.desk-line:first-child{padding-bottom:6px;border-bottom:1px solid var(--desk-header-edge,var(--border))}
.desk-browser-document .desk-heading{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:13px;font-weight:600;color:var(--ink-strong)}
.desk-browser-document .desk-line>.desk-button{flex:none;border:1px solid transparent;border-radius:999px;padding:0 10px;min-height:26px;height:26px;color:var(--muted);transition:background-color .14s ease,border-color .14s ease,color .14s ease,transform .13s var(--ui-ease-spring,ease)}
.desk-browser-document .desk-line>.desk-button:hover{color:var(--ink-strong);background:light-dark(rgb(28 25 23 / 3.2%),rgb(255 255 255 / 6.5%));border-color:light-dark(rgb(28 25 23 / 5.5%),rgb(255 255 255 / 8%))}
.desk-browser-document .desk-line>.desk-button:active{transform:scale(.96)}
@container (max-width:440px){
  .desk-browser-document>.desk-line:first-child{flex-wrap:wrap;row-gap:4px}
  .desk-browser-document>.desk-line:first-child .desk-heading{flex:1 1 120px}
}
.desk-browser-document .desk-document{display:flex;flex:1;flex-direction:column;min-height:180px}
.desk-browser-document>.desk-hint{margin:0;text-align:center}
.desk-browser-document .desk-preview-notice{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:6px 10px;min-width:0}
.desk-browser-document .desk-preview-notice .desk-hint{margin:0;text-align:center}
#workbench .desk-live-preview,#workbench .desk-preview-title .desk-button.desk-live-preview{color:var(--accent-strong)}
#workbench .desk-preview-title .desk-button.desk-live-preview:hover{color:var(--accent-strong);background:transparent}
#workbench .desk-preview-title .desk-button.desk-live-preview:hover::after{background:light-dark(rgb(47 107 95 / 4.5%),rgb(122 179 167 / 9%));border-color:light-dark(rgb(47 107 95 / 11%),rgb(122 179 167 / 16%))}
#workbench .desk-live-preview .ui-icon{color:inherit}
#workbench .desk-live-preview-pill{height:24px;min-height:24px;padding:0 10px 0 8px;gap:5px;border-radius:999px;font-size:11.5px;font-weight:550;color:var(--accent-strong);background:color-mix(in srgb,var(--accent-strong) 9%,transparent);border:1px solid color-mix(in srgb,var(--accent-strong) 18%,transparent);transition:background-color 140ms ease,border-color 140ms ease,transform 130ms var(--ui-ease-spring,ease)}
#workbench .desk-live-preview-pill .ui-icon{width:13px;height:13px;color:inherit}
#workbench .desk-live-preview-pill:hover{background:color-mix(in srgb,var(--accent-strong) 15%,transparent);border-color:color-mix(in srgb,var(--accent-strong) 28%,transparent)}
#workbench .desk-live-preview-pill:active{transform:scale(.96)}
@media (pointer:coarse){#workbench .desk-live-preview-pill{min-height:36px;height:36px;padding:0 12px 0 10px}}
.desk-view-mode{--seg-inset:2.5px;position:relative;display:inline-grid;grid-template-columns:repeat(2,minmax(0,1fr));width:max-content;padding:var(--seg-inset);background:color-mix(in srgb,var(--ink) 5.5%,transparent);border-radius:var(--ui-radius-sm,10px);gap:0;margin-bottom:10px;isolation:isolate}
:root[data-theme="dark"] .desk-view-mode{background:color-mix(in srgb,#fff 7%,transparent)}
.desk-view-mode::before{content:"";position:absolute;inset:var(--seg-inset) auto var(--seg-inset) var(--seg-inset);width:calc(50% - var(--seg-inset));border-radius:7.5px;background:var(--surface-raised);border:1px solid light-dark(rgb(0 0 0 / 8%),rgb(255 255 255 / 10%));box-sizing:border-box;pointer-events:none;transform:translateX(0)}
.desk-view-mode:has(>.desk-button:last-child[aria-pressed="true"])::before{transform:translateX(100%)}
@media (prefers-reduced-motion:no-preference){.desk-view-mode::before{transition:transform 230ms cubic-bezier(.32,1.24,.42,1)}}
.desk-view-mode .desk-button{position:relative;z-index:1;justify-content:center;font-size:11.5px;font-weight:450;padding:0 12px;min-height:26px;height:26px;border:0;border-radius:7.5px;background:transparent!important;box-shadow:none!important;color:var(--muted);transition:color 140ms ease}
.desk-view-mode .desk-button:hover:not([aria-pressed="true"]){color:var(--ink-strong)}
.desk-view-mode .desk-button[aria-pressed="true"]{color:var(--ink-strong);font-weight:550;cursor:default}
#workbench .desk-view-mode .desk-button:active{scale:1;transform:none}
.desk-office-bar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;min-height:var(--ui-h-md,30px)}
.desk-sheet-picker{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto}
.desk-sheet-picker .desk-hint{flex:none;white-space:nowrap}
.desk-document select,.desk-sheet-picker select,.album-search select{appearance:none;-webkit-appearance:none;max-width:min(220px,100%);min-width:0;height:var(--ui-h-md,30px);padding:0 26px 0 10px;font:inherit;font-size:12px;border-radius:var(--ui-radius-sm,10px);background-color:var(--surface-raised);background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3.25 4.75 6 7.5 8.75 4.75' stroke='%2378716c' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 8px center;background-size:12px 12px;color:var(--ink);border:1px solid var(--border);cursor:pointer}
:root[data-theme="dark"] :is(.desk-document select,.desk-sheet-picker select,.album-search select){background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3.25 4.75 6 7.5 8.75 4.75' stroke='%23b5ada3' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]) :is(.desk-document select,.desk-sheet-picker select,.album-search select){background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3.25 4.75 6 7.5 8.75 4.75' stroke='%23b5ada3' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")}}
.desk-document select:hover,.desk-sheet-picker select:hover,.album-search select:hover{border-color:var(--border-strong);background-color:var(--surface-hover)}
.desk-document select:focus-visible,.desk-sheet-picker select:focus-visible,.album-search select:focus-visible{outline:none;border-color:var(--accent);box-shadow:var(--ui-focus-ring,0 0 0 2px var(--accent-glow))}
.desk-office-modes{flex:none;margin-left:auto}
.desk-office-modes .desk-view-mode{margin-bottom:0}
.desk-visual{min-width:0;min-height:0;overflow:auto;flex:1}
.desk-visual:not(.is-source){display:grid;place-items:center;overflow:hidden;border:1px solid var(--border);border-radius:12px;background:var(--desk-paper,var(--surface-raised))}
.desk-visual:not(.is-source):has(>iframe[data-frameless="true"]){background:transparent;border:0;border-radius:0}
.desk-visual iframe{width:100%;height:clamp(230px,45vh,550px);border:0;background:transparent}
.desk-visual img{width:100%;height:auto}
.desk-document :is(audio,video){display:block;width:100%;min-width:0;max-height:60vh;margin:auto}
.desk-document video{border-radius:12px}
.desk-player{position:relative;width:100%;min-width:0;margin:auto;border-radius:12px;overflow:hidden;container-type:inline-size;color:#fff;background:var(--surface-subtle)}
.desk-player:fullscreen{display:grid;background:#000}
.desk-player:fullscreen video{width:100%;height:100%;max-height:100%;object-fit:contain}
.desk-player video{cursor:pointer}
.desk-player button{border:0;box-shadow:none;display:grid;place-items:center;color:white;padding:0;width:28px;height:28px;border-radius:50%;background:transparent;cursor:pointer;flex:none}
.desk-player button:hover{background:#ffffff30}
:root:not([data-input-mode="pointer"]) .desk-player button:focus-visible,:root:not([data-input-mode="pointer"]) .desk-player input:focus-visible{outline:2px solid white;outline-offset:1px}
:root[data-input-mode="pointer"] .desk-player button:focus-visible,:root[data-input-mode="pointer"] .desk-player input:focus-visible{outline:none}
.desk-player svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.desk-player .player-start svg,.player-controls button:first-child svg{fill:currentColor;stroke:none}
.desk-player .player-start{position:absolute;inset:0;margin:auto;background:rgba(18,18,18,.44);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 4px 16px rgba(0,0,0,.22),inset 0 0 0 .5px rgba(255,255,255,.24);width:42px;height:42px}
.desk-player .player-start:hover{background:rgba(18,18,18,.62)}
.desk-player .player-start svg{width:20px;height:20px;transform:translateX(1px)}
.desk-player .player-start[hidden]{display:none}
.player-controls{display:flex;align-items:center;position:absolute;inset:auto 0 0;padding:22px 9px 6px;gap:5px;background:linear-gradient(to top,rgba(16,15,14,.74),rgba(16,15,14,.28) 58%,transparent);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap;opacity:0;transform:translateY(3px);pointer-events:none}
@media(prefers-reduced-motion:no-preference){
  .player-controls{transition:opacity .22s cubic-bezier(.22,1,.36,1),transform .22s cubic-bezier(.22,1,.36,1)}
  .desk-player .player-start{transition:transform .16s cubic-bezier(.22,1,.36,1),background-color .16s ease}
  .desk-player .player-start:hover{transform:scale(1.06)}
  .player-audio input[type=range]{transition:width .18s cubic-bezier(.22,1,.36,1),opacity .16s ease,margin .18s ease}
}
.desk-player:hover:not(.is-idle) .player-controls,.desk-player:has(:focus-visible) .player-controls,.player-controls:active{opacity:1;transform:translateY(0);pointer-events:auto}
.desk-player.is-idle{cursor:none}
.desk-player.is-idle video{cursor:inherit}
.player-controls input[type=range]{appearance:none;-webkit-appearance:none;margin:0 4px;width:0;min-width:0;flex:1;cursor:pointer;height:16px;background:linear-gradient(to right,#fff var(--fill,0%),rgba(255,255,255,.32) var(--fill,0%)) center/100% 3px no-repeat;border-radius:99px}
.player-controls input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:11px;height:11px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.4)}
.player-controls input[type=range]::-moz-range-thumb{width:11px;height:11px;border-radius:50%;border:0;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.4)}
.player-audio{display:flex;align-items:center}
.player-audio input[type=range]{width:0;flex:none;margin:0;opacity:0}
.player-audio:is(:hover,:focus-within) input[type=range]{width:min(15cqw,70px);margin-inline:2px 4px;opacity:1}
@container(max-width:275px){.player-controls span{display:none}.player-controls{padding-inline:3px;gap:0}}
.desk-browser-document .desk-document>img{max-height:100%;border-radius:12px}
.desk-browser-document .desk-document>.code-block{overflow:auto}
#browserPreviewPanel .browser-tool{color:color-mix(in srgb,var(--ink) 80%,var(--muted))}
#browserPreviewPanel .browser-tool .ui-icon{stroke-width:1.75}
#browserPreviewPanel .browser-tool:disabled{opacity:.52;color:var(--muted)}
#browserStart .browser-shortcut-live .browser-shortcut-copy{justify-content:space-between;gap:8px}
#browserStart .browser-shortcut-live:has(.browser-shortcut-tag:empty) .browser-shortcut-copy{justify-content:center}
#browserStart .browser-shortcut-live .browser-shortcut-name{text-align:left;font-family:var(--font-sans);font-size:12px;font-weight:560;color:var(--ink-strong)}
#browserStart .browser-shortcut-live .browser-shortcut-tag{display:inline-flex;font-family:var(--font-mono);font-size:11px;color:var(--muted);opacity:.85}
#browserStart .browser-shortcut-live .browser-shortcut-tag:empty{display:none}
#workbench .is-dragging{opacity:.55;cursor:grabbing}
.desk-capacity-summary{
  background:var(--desk-card);
  border:1px solid var(--desk-card-border);
  box-shadow:none;
  padding:13px 15px;border-radius:14px;
  font-variant-numeric:tabular-nums
}
.desk-capacity-top{justify-content:flex-start;gap:clamp(10px,4cqw,18px);align-items:center}
.desk-capacity-meta{flex:1;min-width:0;display:grid;gap:4px}
.desk-capacity-meta .desk-hint{margin:0;line-height:1.5}
.desk-capacity-tokens{font-size:12.5px;font-weight:500;color:var(--muted);line-height:1.4}
.desk-capacity-tokens strong{font-size:15px;font-weight:620;color:var(--ink-strong)}
@container (max-width:340px){
  .desk-capacity-summary{padding:11px}
  .desk-capacity-tokens strong{font-size:13px}
}
.desk-capacity{flex:none;position:relative;width:clamp(64px,19cqw,86px);aspect-ratio:1;display:grid;place-items:center;border-radius:50%;
  background:var(--desk-paper);
  border:1px solid light-dark(rgb(0 0 0 / 5.5%),rgb(255 255 255 / 7%));
  box-shadow:none
}
.desk-capacity:before{content:"";position:absolute;inset:4px;border-radius:50%;background:conic-gradient(var(--dial-ink,var(--accent)) var(--desk-used),color-mix(in srgb,var(--dial-ink,var(--accent)) 13%,transparent) 0);mask:radial-gradient(farthest-side,transparent calc(100% - 6px),black calc(100% - 5px))}
.desk-capacity strong{font-size:clamp(14px,4.2cqw,18px);font-weight:620;color:var(--dial-ink,var(--accent-strong))}
.desk-capacity progress{position:absolute;inset:0;inline-size:100%;block-size:100%;opacity:0;pointer-events:none}
.desk-pdf{min-height:0;overflow:auto;flex:1;margin-top:10px}
.desk-pdf canvas{display:block;width:100%;height:auto;border-radius:10px;box-shadow:0 2px 10px color-mix(in srgb,#000 10%,transparent),0 0 0 1px color-mix(in srgb,var(--ink) 7%,transparent)}
:root[data-theme="dark"] .desk-pdf canvas{box-shadow:0 6px 22px rgba(0,0,0,.42),0 0 0 1px rgba(255,255,255,.12)}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]) .desk-pdf canvas{box-shadow:0 6px 22px rgba(0,0,0,.42),0 0 0 1px rgba(255,255,255,.12)}}
.desk-pager{justify-content:center;align-items:center;flex-wrap:wrap;gap:4px}
.desk-pager .desk-button{height:26px;min-height:26px;padding:0 10px;background:transparent;border:0;border-radius:999px;font-size:12px;font-weight:520;color:var(--ink)}
.desk-pager .desk-button:enabled:hover{background:var(--surface-hover)}
.desk-pager .desk-button:disabled{opacity:.38;cursor:default}
.desk-pager input{appearance:textfield;-moz-appearance:textfield;font:inherit;font-size:12px;font-weight:560;font-variant-numeric:tabular-nums;text-align:center;width:3.4ch;height:26px;padding:0 4px;border-radius:7px;border:0;color:var(--ink-strong);background:color-mix(in srgb,var(--ink) 6.5%,transparent)}
.desk-pager input::-webkit-inner-spin-button,.desk-pager input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.desk-pager input:hover{background:color-mix(in srgb,var(--ink) 10%,transparent)}
.desk-pager input:focus-visible{outline:none;background:var(--desk-card,var(--surface-raised));box-shadow:var(--ui-focus-ring,0 0 0 1.5px var(--accent-glow))}
.desk-office{min-width:0;min-height:0;overflow:auto;flex:1;margin-top:8px}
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
.desk-prose{background:var(--surface-raised);border:1px solid color-mix(in srgb,var(--border) 78%,transparent);border-radius:var(--ui-radius-md,14px);padding:16px 18px;white-space:pre-wrap;line-height:1.8;overflow-wrap:anywhere;user-select:text;-webkit-user-select:text;box-shadow:none}
.desk-table{overflow:auto;max-height:55vh;border:1px solid color-mix(in srgb,var(--border) 82%,transparent);border-radius:var(--ui-radius-md,14px);background:var(--surface-raised);box-shadow:none;user-select:text;-webkit-user-select:text}
.desk-browser-document .desk-table{max-height:100%}
.desk-table table{border-collapse:separate;border-spacing:0;min-width:100%;text-align:left;font-size:12px;line-height:1.5;font-variant-numeric:tabular-nums}
.desk-table :is(th,td){min-width:6em;max-width:23em;padding:9px 12px;white-space:pre-wrap;overflow-wrap:anywhere;border-bottom:1px solid var(--border);vertical-align:top}
.desk-table :is(th,td).is-numeric{text-align:right;font-variant-numeric:tabular-nums}
.desk-table th{position:sticky;top:0;background:light-dark(#f7f7f6,#22201e);font-weight:600}
.desk-table tr.desk-table-subhead td{font-weight:600;color:var(--ink-strong);background:light-dark(#f2f2f0,#282522)}
.desk-table .desk-sheet-ink{color:var(--sheet-ink)}
:root[data-theme="dark"] .desk-table .desk-sheet-ink{color:color-mix(in srgb,var(--sheet-ink) 48%,var(--ink-strong))}
.desk-table tr:last-child td{border:0}
.desk-table tr:hover td{background:light-dark(rgb(28 25 23 / 2.6%),rgb(255 248 238 / 4%))}
.desk-browser-document .desk-visual{grid-template:100%/100%}
.desk-browser-document .desk-visual iframe{height:100%;max-height:none}
.desk-browser-document .desk-visual:has(>img){background:none;border:0}
.desk-browser-document .desk-visual img{max-height:100%;border-radius:12px;object-fit:contain}
/* Status and direct manipulation. No ambient movement in idle modules. */
#workbench .desk-file .desk-format{
  position:relative;min-height:26px;padding-top:4px;border-radius:4px;
  clip-path:polygon(0 0,calc(100% - 7px) 0,100% 7px,100% 100%,0 100%)
}
.desk-file .desk-format::before{
  content:"";position:absolute;inset:0 0 auto auto;width:7px;height:7px;
  border-bottom-left-radius:2px;background:currentColor;opacity:.3
}
.desk-tree .desk-folder-change{width:6px;height:6px;padding:0;border-radius:50%;background:currentColor;margin-right:4px}
.desk-file[aria-busy=true] .desk-format{color:var(--brand-ink)}
#workbench .checkpoint-list{position:relative;gap:8px}
#workbench .checkpoint-row{position:relative;padding:11px 13px;border-radius:14px;background:var(--desk-card,var(--surface-raised));border:1px solid var(--desk-card-border,color-mix(in srgb,var(--border) 76%,transparent));box-shadow:none}
#workbench .change-card{border-radius:15px;background:var(--desk-card,var(--surface-raised));border-color:var(--desk-card-border,color-mix(in srgb,var(--border) 78%,transparent));box-shadow:none}
:root[data-theme="dark"] #workbench .change-card{box-shadow:none}
#workbench .change-card summary{padding:0 14px;min-height:42px}
#workbench .change-card .change-summary-meta{flex-wrap:wrap;row-gap:2px}
#workbench .desk-diff-balance{
  display:inline-block;flex:none;width:38px;height:6px;border-radius:2px;
  background:linear-gradient(90deg,var(--accent) var(--added),var(--danger) var(--added));
  -webkit-mask:repeating-linear-gradient(90deg,black 0 6px,transparent 6px 8px);
  mask:repeating-linear-gradient(90deg,black 0 6px,transparent 6px 8px)
}
#workbench .change-card[open] summary{background:transparent;border-bottom:1px solid color-mix(in srgb,var(--border) 72%,transparent)}
#workbench .change-card summary:hover{background:light-dark(rgb(28 25 23 / 2.8%),rgb(255 248 238 / 4.5%))}
#workbench #changesPanel .changes-filter-field{margin-bottom:10px}
#workbench #changesPanel .compact-filter-input{height:var(--ui-h-md,30px);min-height:var(--ui-h-md,30px);padding:0 10px;padding-inline-start:31px;border-radius:var(--ui-radius-sm,10px);background:var(--desk-card,var(--surface-raised));border:1px solid color-mix(in srgb,var(--border) 88%,transparent);font-size:12px}
#workbench #changesPanel .compact-filter-input:focus-visible{outline:none;border-color:var(--accent);box-shadow:var(--ui-focus-ring,0 0 0 1.5px var(--accent-glow))}
#workbench .task-overview-stats .desk-stepped{
  height:6px;mask:repeating-linear-gradient(90deg,black 0 calc(var(--plan-step) - 2px),transparent calc(var(--plan-step) - 2px) var(--plan-step))
}
#workbench .task-overview-card.is-running .task-overview-status{color:var(--accent-strong)}
#workbench .task-overview-card[data-outcome=failed] .task-overview-status{color:var(--desk-danger-ink)}
#workbench .task-overview-card[data-outcome=review_pending] .task-overview-status{color:var(--desk-warning-ink)}
#workbench .task-overview-card:is([data-outcome=stopped],[data-outcome=interrupted],[data-outcome=paused]) .task-overview-status{color:var(--muted)}
#workbench .task-overview-card:is([data-outcome=stopped],[data-outcome=interrupted],[data-outcome=paused]) .task-overview-status::before{background:color-mix(in srgb,var(--muted) 60%,transparent)}
#workbench #planReview .is-in_progress .review-text{color:var(--ink-strong);font-weight:600}
.desk-capacity.is-warm{--dial-ink:var(--desk-warning-ink)}
.desk-capacity.is-hot{--dial-ink:var(--desk-danger-ink)}
.desk-threshold{position:absolute;inset:5px auto 5px calc(50% - 2px);width:4px;pointer-events:none}
.desk-threshold::before{content:"";display:block;width:4px;height:4px;border-radius:50%;background:color-mix(in srgb,var(--muted) 58%,transparent);box-shadow:0 0 0 1.5px var(--desk-card,var(--surface-raised))}
.desk-context-row:has([aria-pressed=true]) .desk-format{background:color-mix(in srgb,currentColor 15%,transparent)}
#shellAgent .desk-line[data-status]{border-radius:8px;padding:4px 7px;align-items:baseline}
#shellAgent .desk-line[aria-busy=true]{background:color-mix(in srgb,var(--accent) 7%,transparent)}
#shellAgent .desk-line[aria-busy=true] small{color:var(--accent-strong);background:color-mix(in srgb,var(--accent) 14%,transparent)}
#shellAgent .desk-line[aria-busy=true]::before{color:var(--accent-strong)}
#shellPorts:not(:empty){grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr))}
#shellPorts>.desk-line{grid-column:1/-1}
#shellPorts .desk-port{padding:8px 11px;min-height:34px;font-weight:520;background:light-dark(rgb(28 25 23 / 3%),rgb(255 248 238 / 4.5%));border:1px solid light-dark(rgb(28 25 23 / 6.5%),rgb(255 248 238 / 8%));border-radius:10px}
#shellPorts .desk-port:hover{translate:0 -1px}
#shellPorts .desk-port span{font-variant-numeric:tabular-nums}
#shellPorts .desk-port .ui-icon{margin-right:0}
#shellActions .desk-shell-tab.is-closed{opacity:.68}
#shellActions .desk-shell-tab.is-closed:has([aria-pressed=true]){opacity:.86}
#shellActions .desk-shell-tab.is-closed [aria-pressed] .ui-icon{color:var(--faint)}
#shellActions .desk-shell-tab.is-closed [aria-pressed] span{color:var(--muted);font-weight:450}
#shellActions .desk-shell-tab.is-closed [aria-pressed]::after{content:"";width:5px;height:5px;border-radius:50%;border:1px solid var(--faint);flex:none;margin-left:2px}
#shellAgent:not(:empty){background:var(--desk-card,var(--surface-raised));border:1px solid var(--desk-card-border,color-mix(in srgb,var(--border) 76%,transparent));border-radius:15px;padding:10px 12px;box-shadow:none}
:root[data-theme="dark"] #shellAgent:not(:empty){box-shadow:none}
#shellAgent:not(:empty) .desk-heading{padding-inline:7px}
#terminalPanel #shellView:not([hidden])~#shellAgent:not(:empty){border-top:0;padding-top:10px}
#terminalPanel #shellAgent:not(:empty)~#shellPorts:not(:empty){border-top:0;padding-top:12px}
#shellPorts .desk-port:hover .ui-icon{color:inherit}
@property --desk-used{syntax:"<angle>";inherits:true;initial-value:0deg}
@keyframes desk-meter{from{--desk-used:var(--desk-from)}}
@keyframes desk-pulse{50%{opacity:.48;scale:.8}}
@keyframes desk-write{from{background:color-mix(in srgb,var(--accent) 18%,transparent)}}
@keyframes desk-read{to{rotate:360deg}}
@media(prefers-reduced-motion:no-preference){
  #workbench :is(.desk-button,.task-action-card,.change-card summary,.browser-shortcut,.desk-shell-tab){
    transition:background-color .15s var(--ui-ease-out,ease),color .15s var(--ui-ease-out,ease),border-color .15s var(--ui-ease-out,ease),translate .18s var(--ui-ease-spring,ease),scale .14s var(--ui-ease-spring,ease)
  }
  #workbench :is(.desk-button,.browser-shortcut,.desk-view-mode .desk-button):not(:disabled):active{scale:.98}
  #workbench :is(.desk-format,.desk-button>.ui-icon,.browser-slate-back,.browser-slate-card){
    transition:translate .24s var(--ui-ease-spring,cubic-bezier(.22,1,.36,1)),rotate .24s,color .16s
  }
  #workbench .desk-file:hover:not(:disabled) .desk-format{translate:0 -1px;rotate:-5deg}
  #workbench .desk-file[aria-expanded]:hover>.ui-icon{translate:1px -1px;rotate:-6deg}
  #workbench .desk-port:hover>.ui-icon{translate:1px -1px}
  #workbench .desk-context-row .desk-button[aria-pressed]:hover>.ui-icon{rotate:-16deg}
  #workbench .desk-written{animation:desk-write 1.1s ease-out}
  #workbench .desk-capacity.is-updating{animation:desk-meter .42s cubic-bezier(.22,1,.36,1)}
  #workbench .task-overview-card.is-running .task-overview-status::before,
  #workbench #planReview .is-in_progress .review-marker::after,
  #shellAgent [aria-busy=true] small,.desk-file[aria-busy=true] .desk-format::before{animation:desk-pulse 1.5s ease-in-out infinite}
  #shellPorts[aria-busy=true] .desk-icon .ui-icon,.desk-bar:has(~.desk-shelf .desk-tree[aria-busy=true],~.desk-tree[aria-busy=true]) .ui-icon{animation:desk-read .9s linear infinite}
  #workbench .browser-shortcut:hover{translate:0 -2px}
  #workbench .browser-intro:has(.browser-shortcut:hover) .browser-slate-back{translate:4px -3px}
  #workbench .browser-intro:has(.browser-shortcut:hover) .browser-slate-card{translate:0 -2px}
}
@keyframes desk-hint{from{opacity:0}to{opacity:1}}
@keyframes desk-settle{from{opacity:.55;transform:translateY(4px)}to{opacity:1;transform:none}}
@container (max-width:360px){
  #workbench{--desk-inset:14px}
  #workbench.has-desk-rail .inspector-content,#workbench #terminalPanel{--desk-inset:14px}
  #workbench .workbench-header{padding-inline:8px;gap:4px}
  #workbench .workbench-tabs .inspector-tab{min-width:27px;flex-basis:27px;padding-inline:4px}
  #workbench .inspector-content:not([hidden]){padding-inline:14px}
}

/* On a touch display, keep the full strip tappable without making the desktop chrome larger. */
@media (pointer:coarse) {
  #workbench:not(.has-desk-rail) .workbench-tabs {
    flex:0 1 max-content;
    min-width:0;
    overflow-x:auto;
    scrollbar-width:none;
  }
  #workbench .workbench-tabs button:hover::before { display:none; }
  #workbench:not(.has-desk-rail) .workbench-tabs .inspector-tab {
    flex:0 0 auto;
    min-width:40px;
    height:40px;
  }
  #workbench:not(.has-desk-rail) .workbench-header>.icon-button {
    width:40px;
    min-width:40px;
    height:40px;
    padding:0;
  }
  #workbench:not(.has-desk-rail) .workbench-tabs .ui-icon { width:20px; height:20px; }
  #workbench #runPanel .inspector-tab { min-height:40px; }
  @container (max-width:459px) {
    #workbench:not(.has-desk-rail) .workbench-tabs .inspector-tab.is-active { padding:0; }
    #workbench .workbench-tabs .inspector-tab.is-active::after { display:none; }
  }
  @container (max-width:410px) {
    #workbench:not(.has-desk-rail) .workbench-header { gap:0; padding-inline:0; }
    #workbench:not(.has-desk-rail) .workbench-tabs {
      flex:1; min-width:0; justify-content:space-evenly; gap:0; padding:0; border:none;
      background:none; box-shadow:none;
    }
  }
}
`;
