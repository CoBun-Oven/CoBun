/** Header actions for file previews, board and inline media surfaces. */
export const WEB_UI_OUTPUT_STYLES = String.raw`
#workbench #artifactsPanel:not([hidden]){gap:10px}
#workbench #artifactsPanel:focus,#workbench #artifactsPanel:focus-visible{outline:none}
#workbench :is(#artifactsPanel,#filesPanel) .desk-preview-title h3{font-size:13.5px;font-weight:600;letter-spacing:-.01em;color:var(--ink-strong);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#workbench :is(#artifactsPanel,#filesPanel) .desk-preview-title h3.desk-title-split{display:flex;align-items:baseline;text-overflow:clip}
#workbench .desk-title-stem{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#workbench .desk-title-ext{flex:none;white-space:nowrap;color:var(--muted);font-weight:500}
.desk-preview-title{-webkit-user-select:none;user-select:none}
#artifactsPanel .desk-visual:has(>img){background:none;border:0}
#artifactsPanel .desk-visual img{object-fit:contain;max-height:100%;border-radius:10px}
#artifactsPanel .desk-visual:not(.is-source):has(>iframe){grid-template:100%/100%}
#artifactsPanel .desk-visual iframe{height:100%}
#workbench .desk-preview-title h3{flex:1;min-width:0}
#workbench .desk-preview-title .desk-output-actions{flex:none;flex-wrap:nowrap;gap:4px}
#workbench .desk-preview-title .desk-output-file-actions{flex:none;flex-wrap:nowrap;gap:2px;position:relative}
#workbench .desk-preview-title .desk-output-modes{display:inline-flex;align-items:center;gap:2px}
#workbench .desk-preview-title .desk-output-modes[role="group"]{position:relative;display:inline-grid;grid-auto-flow:column;grid-auto-columns:24px;gap:2px;padding:2px;border-radius:10px;background:light-dark(rgb(0 0 0 / 4.5%),rgb(255 255 255 / 7%));border:1px solid light-dark(rgb(0 0 0 / 5.5%),rgb(255 255 255 / 7%));box-shadow:none}
#workbench .desk-preview-title .desk-output-modes[role="group"]::before{content:"";position:absolute;top:2px;bottom:2px;left:2px;width:24px;border-radius:7.5px;background:light-dark(#ffffff,#2b2723);border:1px solid light-dark(rgb(0 0 0 / 8%),rgb(255 255 255 / 10%));box-sizing:border-box;pointer-events:none;transform:translateX(0)}
#workbench .desk-preview-title .desk-output-modes[role="group"]:has(>:nth-child(2)[aria-pressed="true"])::before{transform:translateX(26px)}
#workbench .desk-preview-title .desk-output-modes[role="group"]:has(>:nth-child(3)[aria-pressed="true"])::before{transform:translateX(52px)}
@media (prefers-reduced-motion:no-preference){#workbench .desk-preview-title .desk-output-modes[role="group"]::before{transition:transform 230ms cubic-bezier(.32,1.24,.42,1)}}
#workbench .desk-preview-title .desk-output-modes:empty{display:none}
#workbench .desk-preview-title .desk-output-modes+.desk-output-file-actions{padding-left:6px}
#workbench .desk-preview-title .desk-output-modes+.desk-output-file-actions::before{content:"";position:absolute;left:0;top:50%;translate:0 -50%;width:1px;height:14px;background:color-mix(in srgb,var(--border-strong) 75%,transparent)}
#workbench .desk-preview-title .desk-button{position:relative;margin:0;padding:0;width:var(--ui-h-sm,28px);height:var(--ui-h-sm,28px);min-height:var(--ui-h-sm,28px);border:0;border-radius:999px;justify-content:center;color:var(--muted);background:transparent;box-sizing:border-box;transition:color .14s ease,transform .13s var(--ui-ease-spring,ease)}
#workbench .desk-preview-title .desk-button::after{content:"";position:absolute;inset:2px;border-radius:999px;border:1px solid transparent;background:transparent;pointer-events:none;transition:background-color .14s ease,border-color .14s ease}
#workbench .desk-preview-title .desk-button:active{transform:scale(.94)}
#workbench .desk-preview-title .desk-output-modes[role="group"] .desk-button{position:relative;z-index:1;width:24px;height:24px;min-height:24px;padding:0;border:0;border-radius:7.5px;background:transparent!important}
#workbench .desk-preview-title .desk-output-modes[role="group"] .desk-button::after{display:none}
#workbench .desk-preview-title .desk-output-modes[role="group"] .desk-button:hover:not([aria-pressed=true]){color:var(--ink-strong)}
#workbench .desk-preview-title .desk-output-modes[role="group"] .desk-button[aria-pressed=true]{color:var(--ink-strong);cursor:default}
#workbench .desk-preview-title .desk-output-modes[role="group"] .desk-button:active{transform:none}
#workbench .desk-preview-title>.desk-button{margin-inline-start:-6px}
#workbench .desk-preview-title .desk-button span{display:none}
#workbench .desk-preview-title .desk-button.desk-live-preview{color:var(--accent-strong);background:transparent}
#workbench .desk-preview-title .desk-button.desk-live-preview:hover{color:var(--accent-strong);background:transparent}
#workbench .desk-preview-title .desk-button.desk-live-preview:hover::after{background:light-dark(rgb(47 107 95 / 4.5%),rgb(122 179 167 / 9%));border-color:light-dark(rgb(47 107 95 / 11%),rgb(122 179 167 / 16%))}
#workbench .desk-preview-title .desk-button .ui-icon{position:relative;z-index:1;width:15px;height:15px;color:inherit}
#workbench .desk-preview-title .desk-button:hover{color:var(--ink-strong);background:transparent}
#workbench .desk-preview-title .desk-button:hover::after{background:light-dark(rgb(28 25 23 / 3.2%),rgb(255 255 255 / 6.5%));border-color:light-dark(rgb(28 25 23 / 5.5%),rgb(255 255 255 / 8%))}
:root:not([data-input-mode="pointer"]) #workbench .desk-preview-title .desk-button:focus-visible{color:var(--ink-strong);outline:none;box-shadow:none}
:root:not([data-input-mode="pointer"]) #workbench .desk-preview-title .desk-button:focus-visible::after{background:light-dark(rgb(28 25 23 / 4%),rgb(255 255 255 / 7%));border-color:light-dark(rgb(28 25 23 / 18%),rgb(255 255 255 / 24%))}
:root[data-input-mode="pointer"] #workbench .desk-preview-title .desk-button:focus-visible{outline:none;box-shadow:none}

/* Albums and canvas */
.album-menu{width:min(184px,calc(100vw - 16px));box-sizing:border-box;padding:6px;border-color:var(--border-strong);border-radius:var(--ui-radius-md,14px)}
.album-menu:has(input){width:min(256px,calc(100vw - 16px))}
.album-menu .output-filter{margin-bottom:0;background:var(--surface-subtle);border-radius:8px;font-size:12px}
.album-menu .output-filter:focus{outline:none;background:var(--surface-raised);border-color:light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 30%));box-shadow:none}
.album-menu:has(>.output-filter) .album-options{margin-top:6px;padding-top:6px;border-top:1px solid var(--border)}
.album-options{display:flex;flex-direction:column;gap:2px;max-height:min(240px,60vh);overflow:auto;overscroll-behavior:contain}
.album-options .desk-button{display:flex;box-sizing:border-box;height:var(--ui-h-md,30px);padding:4px 8px}
:root:not([data-input-mode="pointer"]) .album-options .desk-button:focus-visible{outline:none;background:var(--surface-hover);box-shadow:inset 0 0 0 1px var(--border-strong)}
:root[data-input-mode="pointer"] .album-options .desk-button:focus-visible{outline:none;box-shadow:none}
.album-options .desk-button[hidden]{display:none}
.album-options .desk-button small{color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
.album-menu:has(input) .album-options .desk-button small{padding:1px 6px;border-radius:6px;background:color-mix(in srgb,var(--ink) 7%,transparent);font-size:10.5px;font-weight:550;line-height:16px}
.album-menu:not(:has(input)) .desk-button:has(small):not(:last-child){margin-bottom:7px;position:relative}
.album-menu:not(:has(input)) .desk-button:has(small):not(:last-child):after{content:"";position:absolute;bottom:-4px;left:6px;right:6px;height:1px;background:var(--border)}
.album-menu .desk-hint{margin:8px 8px 4px;padding-top:6px;border-top:1px solid var(--border)}
#workbench #artifactsPanel .output-board{position:relative;display:flex;flex-direction:column;flex:1 0 240px;gap:10px;min-width:0;min-height:240px;isolation:isolate}
.output-filter{width:100%;min-width:0;height:var(--ui-h-md,30px);padding:0 10px;background:var(--desk-card,var(--surface-raised));border:1px solid var(--desk-card-border,var(--border));border-radius:var(--ui-radius-sm,10px);font:inherit;font-size:12px;color:var(--ink)}
.output-filter:focus-visible{outline:none;border-color:light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 30%));box-shadow:none}
.album-search:not([hidden]),.album-tools:not([hidden]){display:flex;align-items:center;gap:8px;min-width:0}
@container (max-width:420px){
  .album-tools:not([hidden]):has(.album-version:not([hidden])){flex-wrap:wrap;row-gap:6px}
  .album-tools:not([hidden]):has(.album-version:not([hidden])) .album-version{flex:1 1 calc(50% - 24px);min-width:96px}
}
:is(.album-type,.album-version){appearance:none;-webkit-appearance:none;box-sizing:border-box;padding:0 24px 0 9px;background:var(--desk-card,var(--surface-raised)) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%2369625b' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E") right 7px center/12px 12px no-repeat;border:1px solid var(--desk-card-border,var(--border));color:var(--ink);font:inherit;text-overflow:ellipsis;cursor:pointer;transition:border-color .14s ease,background-color .14s ease}
:root[data-theme="dark"] :is(.album-type,.album-version){background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23a1988f' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E")}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) :is(.album-type,.album-version){background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23a1988f' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E")}}
:is(.album-type,.album-version):hover{border-color:var(--border-strong);background-color:var(--surface-hover)}
:is(.album-type,.album-version):focus-visible{outline:none;border-color:light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 30%));box-shadow:none}
.album-type{flex:none;max-width:44%;height:var(--ui-h-md,30px);border-radius:var(--ui-radius-sm,10px);font-size:12px}
.album-version{flex:1;min-width:0;height:28px;border-radius:8px;font-size:11.5px}
#workbench .album-tools .album-swap{flex:none;width:28px;min-width:28px;height:28px;padding:0;border-radius:999px;font-size:13px;line-height:1;transition:background-color 140ms ease,color 140ms ease,transform 130ms var(--ui-ease-spring,ease)}
#workbench .album-tools .album-swap:active:not(:disabled){transform:scale(.94)}
#workbench .album-tools button[aria-pressed=true]{color:var(--accent-strong);background:var(--surface-hover)}
.output-board.is-curtain .output-pane{cursor:ew-resize;pointer-events:none}
.output-board.is-curtain .output-pane.is-curtain-before{z-index:1!important;clip-path:inset(0 calc(100% - var(--curtain-split,50%)) 0 0)}
.output-board.is-curtain .output-pane.is-curtain-after{z-index:2!important;clip-path:inset(0 0 0 var(--curtain-split,50%))}
.output-board.is-curtain .output-pane :is(.output-caption,.album-member,.output-cite,.output-enlarge){display:none}
.album-curtain{background:transparent;box-shadow:0 0 0 1px var(--border);position:absolute;left:0;top:0;z-index:8;border-radius:11px;cursor:ew-resize;touch-action:none;-webkit-user-select:none;user-select:none;overflow:hidden}
.album-curtain[hidden]{display:none}
.album-curtain-line{position:absolute;top:0;bottom:0;left:var(--curtain-split,50%);width:1.5px;transform:translateX(-50%);background:rgba(255,255,255,.92);box-shadow:0 0 0 .5px rgba(0,0,0,.22);pointer-events:none}
.album-curtain-handle{position:absolute;top:50%;left:clamp(18px,var(--curtain-split,50%),100% - 18px);transform:translate(-50%,-50%);width:28px;height:28px;border-radius:999px;display:grid;place-items:center;color:var(--ink-strong);background:light-dark(rgb(255 255 255 / 92%),rgb(34 31 28 / 92%));-webkit-backdrop-filter:blur(14px) saturate(1.4);backdrop-filter:blur(14px) saturate(1.4);border:1px solid light-dark(rgb(0 0 0 / 14%),rgb(255 255 255 / 22%));box-shadow:0 2px 8px rgba(0,0,0,.18);transition:transform 130ms var(--ui-ease-spring,ease),background-color 130ms ease}
.album-curtain-handle svg{width:14px;height:14px}
.album-curtain:hover .album-curtain-handle{transform:translate(-50%,-50%) scale(1.07)}
.album-curtain.is-dragging .album-curtain-handle{transform:translate(-50%,-50%) scale(.96)}
:root:not([data-input-mode="pointer"]) .album-curtain-handle:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
:root[data-input-mode="pointer"] .album-curtain-handle:focus-visible{outline:none}
.album-curtain-tag{position:absolute;top:var(--label-top,8px);max-width:42%;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:520;line-height:17px;color:#fff;background:rgba(18,18,18,.58);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border:.5px solid rgba(255,255,255,.16);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;transition:opacity 140ms ease}
.album-curtain-tag.is-before{left:8px;max-width:min(42%,var(--curtain-split,50%) - 16px)}
.album-curtain-tag.is-after{right:8px;max-width:min(42%,100% - var(--curtain-split,50%) - 16px)}
.album-curtain.is-dragging .album-curtain-tag{opacity:.42}
.album-search input,.album-name{min-width:0;flex:1}
.album-name{background:transparent;border:1px solid transparent;border-radius:var(--ui-radius-sm,10px);font:inherit;color:var(--ink);font-size:12px;font-weight:550;height:var(--ui-h-md,30px);padding:0 8px}
.album-name:hover,.album-name:focus{background:var(--surface-raised);border-color:var(--border)}
.album-name:focus{outline:none;border-color:light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 30%));box-shadow:none}
#workbench .album-tools button,#workbench .album-member button{min-width:26px;min-height:26px;padding:0 5px;color:var(--muted);background:none;border:0;border-radius:7px;font:inherit;font-size:11px;white-space:nowrap}
#workbench .album-tools button:first-child{font-size:21px}
#workbench .album-tools button:hover{background:var(--surface-hover);color:var(--ink)}
.album-out,.album-member,.album-count{display:none}
.album-drag .album-tools:not([hidden]){height:30px;justify-content:center;box-sizing:border-box;border-radius:9px;border:1px dashed var(--border);color:var(--muted)}
.album-drag .album-tools.drop-target{background:light-dark(rgb(0 0 0 / 6%),rgb(255 255 255 / 9%));color:var(--ink-strong);border-color:light-dark(rgb(0 0 0 / 26%),rgb(255 255 255 / 30%))}
.album-drag .album-tools>:not(.album-out){display:none}
.album-drag .album-tools .album-out{display:block;font-size:12px}
.is-album .output-viewport{cursor:auto;overflow-x:hidden;-webkit-user-select:none;user-select:none}
.is-album .output-pane{cursor:pointer;isolation:isolate;-webkit-user-select:none;user-select:none}
.is-album .output-pane.is-stack>.desk-document,.is-album.is-overview .output-pane:not(.is-media)>.desk-document{pointer-events:none}
.is-album .output-pane.is-stack:before,.is-album .output-pane.is-stack:after{content:"";position:absolute;inset:0;border-radius:inherit;background:color-mix(in srgb,var(--ink) 12%,var(--desk-surface,var(--sidebar)));opacity:.82;box-shadow:0 2px 6px color-mix(in srgb,#000 9%,transparent),inset 0 0 0 .5px color-mix(in srgb,var(--ink) 10%,transparent);z-index:-1;transform:translateY(3.5px) scaleX(.95);transition:transform .2s var(--ui-ease-spring,cubic-bezier(.22,1,.36,1)),box-shadow .2s ease}
:root[data-theme="dark"] .is-album .output-pane.is-stack:before,:root[data-theme="dark"] .is-album .output-pane.is-stack:after{background:color-mix(in srgb,#fff 8%,var(--desk-card,var(--surface-raised)));opacity:.78;box-shadow:0 2px 8px rgba(0,0,0,.38),inset 0 0 0 .5px rgba(255,255,255,.09)}
.is-album .output-pane.is-stack:before{background:color-mix(in srgb,var(--ink) 18%,var(--desk-surface,var(--sidebar)));opacity:.66;transform:translateY(7px) scaleX(.89);z-index:-2}
:root[data-theme="dark"] .is-album .output-pane.is-stack:before{background:color-mix(in srgb,#fff 5%,var(--desk-card,var(--surface-raised)));opacity:.62}
.is-album .output-pane.is-stack:hover:after{transform:translateY(5px) scaleX(.96) rotate(1deg)}
.is-album .output-pane.is-stack:hover:before{transform:translateY(9px) scaleX(.9) rotate(-1deg)}
@media(prefers-reduced-motion:no-preference){
  /* Keep the grab point fixed when a hover becomes a drag. */
  .is-album:not(.album-drag) .output-pane{transition:box-shadow .18s var(--ui-ease-out,ease)}
}
.is-album .is-stack .album-count{display:block;position:absolute;right:6px;bottom:6px;padding:2px 7px;color:white;background:rgba(20,18,16,.74);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);box-shadow:0 1px 4px rgba(0,0,0,.22),inset 0 0 0 .5px rgba(255,255,255,.16);border-radius:7px;font-size:11px;font-weight:550;line-height:16px;font-variant-numeric:tabular-nums;pointer-events:none}
.is-album .is-member .album-member{display:flex;position:absolute;right:5px;top:5px;background:rgba(20,18,16,.74);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);box-shadow:0 1px 4px rgba(0,0,0,.22),inset 0 0 0 .5px rgba(255,255,255,.14);border-radius:7px;opacity:0;pointer-events:none}
.is-album .is-member:is(:hover,:focus-within) .album-member{opacity:1;pointer-events:auto}
#workbench .album-member button{color:white;font-size:15px}
#workbench .album-member button:hover{background:#ffffff26}
.is-album .is-member .output-caption{max-width:calc(100% - 68px)}
.output-board.is-album .output-pane .output-enlarge{display:none}
.is-album .is-stack .output-caption{max-width:calc(100% - 12px);pointer-events:none}
.is-album .output-pane.album-dragging,.is-album .output-pane.album-dragging *{pointer-events:none!important;cursor:grabbing}
.is-album .output-pane.album-dragging{opacity:.92;z-index:6;box-shadow:0 12px 28px light-dark(rgb(0 0 0 / 16%),rgb(0 0 0 / 42%)),0 0 0 1px light-dark(rgb(0 0 0 / 12%),rgb(255 255 255 / 22%));--tile-zoom:.68}
.is-album .output-pane.drop-target{--tile-zoom:.95;scale:1;outline:none;opacity:.82;filter:brightness(.94);box-shadow:var(--tile-frame)}
:root[data-theme="dark"] .is-album .output-pane.drop-target{filter:brightness(1.12)}
.album-drag .output-pane .output-caption,.album-drag .output-pane .album-member,.album-drag .output-pane .output-cite{visibility:hidden}
.album-cue{position:absolute;z-index:8;pointer-events:none;-webkit-user-select:none;user-select:none;font-size:11.5px;font-weight:500;line-height:18px;letter-spacing:-.01em;white-space:nowrap;padding:4px 11px;color:var(--ink-strong);background:light-dark(rgb(255 255 255 / 92%),rgb(34 31 28 / 92%));backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:none;border:1px solid light-dark(rgb(0 0 0 / 12%),rgb(255 255 255 / 14%));border-radius:999px}
.output-composer-cue{position:fixed;z-index:920;max-width:min(280px,calc(100vw - 24px));overflow:hidden;text-overflow:ellipsis}
.output-composer-cue[hidden]{display:none}
.album-cue.is-ready{color:var(--canvas);background:var(--ink-strong);font-weight:600;border-color:transparent;box-shadow:none}
@media(prefers-reduced-motion:no-preference){
 .output-board.is-album.album-drag .output-stage .output-pane{transition:transform .13s ease-out}
}
.is-album .output-pane .desk-player .player-start{width:30px;height:30px}
.is-album .output-pane .desk-player .player-start svg{height:16px;width:16px}
@media(hover:none){.is-album .is-member .album-member{opacity:1;pointer-events:auto}}
.output-zoom:not([hidden]){display:flex;align-items:center;align-self:flex-end;gap:4px;max-width:100%;height:30px;padding:0 5px;border-radius:var(--ui-radius-pill,999px);background:light-dark(rgb(255 255 255 / 88%),rgb(36 33 30 / 86%));backdrop-filter:blur(16px) saturate(1.5);-webkit-backdrop-filter:blur(16px) saturate(1.5);border:1px solid light-dark(rgb(0 0 0 / 9%),rgb(255 255 255 / 12%));box-shadow:none;flex:none}
:root[data-theme="dark"] .output-zoom:not([hidden]){background:rgb(36 33 30 / 86%);box-shadow:none}
#workbench .output-zoom button{display:grid;place-items:center;padding:0;width:22px;height:22px;min-height:0;border:0;border-radius:var(--ui-radius-pill,999px);background:none;color:var(--sidebar-muted);font:400 16px/1 system-ui;box-shadow:none;transition:background-color .14s ease,color .14s ease,transform .12s ease}
#workbench .output-zoom button:enabled:hover{color:var(--ink-strong);background:light-dark(rgb(0 0 0 / 5%),rgb(255 255 255 / 8%))}
#workbench .output-zoom button:enabled:active{transform:scale(.9)}
#workbench .output-zoom button:disabled{opacity:.35}
.output-zoom .output-zoom-slider{appearance:none;-webkit-appearance:none;cursor:pointer;width:112px;min-width:0;height:22px;margin:0;padding:0;border:0;border-radius:5px;background:linear-gradient(to right,light-dark(rgb(0 0 0 / 48%),rgb(255 255 255 / 58%)) var(--fill),light-dark(rgb(0 0 0 / 11%),rgb(255 255 255 / 15%)) var(--fill)) center/100% 3px no-repeat}
.output-zoom-slider::-webkit-slider-thumb{-webkit-appearance:none;width:12px;height:12px;border-radius:50%;background:light-dark(#ffffff,#eceae6);border:1px solid light-dark(rgb(0 0 0 / 20%),rgb(255 255 255 / 24%));box-shadow:none;transition:transform .14s ease,border-color .14s ease}
.output-zoom-slider::-webkit-slider-thumb:hover{transform:scale(1.14);border-color:light-dark(rgb(0 0 0 / 34%),rgb(255 255 255 / 40%))}
.output-zoom-slider::-moz-range-thumb{width:12px;height:12px;border-radius:50%;background:light-dark(#ffffff,#eceae6);border:1px solid light-dark(rgb(0 0 0 / 20%),rgb(255 255 255 / 24%))}
.output-zoom-slider:focus-visible{outline:1.5px solid light-dark(rgb(0 0 0 / 28%),rgb(255 255 255 / 34%));outline-offset:2px}
.output-viewport{touch-action:pan-x pan-y;cursor:grab;flex:1;min-height:0;position:relative;overflow:auto;scrollbar-width:none;overscroll-behavior:contain;overflow-anchor:none;border-radius:var(--ui-radius-md,14px);outline:none;-webkit-user-select:none;user-select:none}
.output-viewport:focus,.output-viewport:focus-visible{outline:none}
.output-board.is-free:not(.is-album):not(.is-zoomed) .output-viewport{background-image:linear-gradient(to bottom,var(--desk-paper) 0,transparent 14px),radial-gradient(circle,color-mix(in srgb,var(--ink) 6%,transparent) 1px,transparent 1px);background-size:100% 100%,20px 20px;background-position:0 0,10px 14px;background-repeat:no-repeat,repeat}
.output-viewport>.desk-hint{position:absolute;inset:20% 0 auto;text-align:center}
.output-paper,.output-stage{transition-property:none;outline:none;-webkit-user-select:none;user-select:none}
.output-viewport::selection,.output-paper::selection,.output-stage::selection,.album-cue::selection,.output-board.is-overview .output-viewport ::selection{background:transparent}
.output-board:not(.is-overview) .output-pane:not(.is-media) .desk-document{-webkit-user-select:text;user-select:text}
.output-paper{position:relative;overflow:clip}
.output-stage{
  --output-scale:1;
  --grip:calc(1px / var(--output-scale));
  --output-ui-scale:min(1,1 / var(--output-scale));
  position:absolute;left:6px;top:6px;transform-origin:0 0
}
.output-viewport.is-panning,.output-viewport.is-panning *{cursor:grabbing}
.output-pane{cursor:auto;position:absolute;inset:0 auto auto;display:flex;flex-direction:column;min-width:0;min-height:0;border-radius:11px;outline:none;outline-offset:2px}
.output-pane:focus{outline:none}
.output-pane>.desk-document{min-width:0;min-height:0;display:flex;flex:1;flex-direction:column;overflow:auto}
.output-pane.is-media>.desk-document{border-radius:inherit;overflow:hidden;touch-action:pan-x pan-y;user-select:none;-webkit-user-select:none}
.output-board.is-free .output-pane.is-media>.desk-document{touch-action:none}
.output-pane>.desk-document>img{width:100%;height:100%;max-height:100%;object-fit:contain;border-radius:inherit}
.output-pane>.desk-document>.desk-player:not(:fullscreen){height:100%;display:flex;min-height:0;border-radius:inherit}
.output-pane>.desk-document>.desk-player:not(:fullscreen) video{min-height:0;max-height:100%;object-fit:contain}
.output-board.is-overview .output-pane{
  --tile-frame:0 0 0 1px light-dark(rgb(0 0 0 / 7.5%),rgb(255 255 255 / 10%));
  --tile-depth:0 0 0 0 transparent;
  box-shadow:var(--tile-frame),var(--tile-depth);
}
.is-overview .output-pane:not(.is-media)>.desk-document,.output-placeholder{background:var(--desk-card,var(--surface-raised));border-radius:inherit}
.output-placeholder{flex:1;display:flex;flex-direction:column;gap:6px;justify-content:center;align-items:center;font-size:12px;color:var(--muted)}
.output-placeholder span{max-width:90%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink);font-weight:520}
/* Show the format of an unopened file without requesting the document. */
.output-pane:not(.is-media) .output-placeholder{
  container-type:size;gap:9px;
  background:linear-gradient(155deg,var(--desk-card) 46%,var(--paper-tint))
}
@container (min-width:94px) and (min-height:91px) {
  .output-placeholder .desk-format{
    position:relative;width:44px;height:51px;border-radius:6px;
    padding-top:12px;letter-spacing:0;
    background:linear-gradient(152deg,color-mix(in srgb,currentColor 7%,var(--desk-card)),color-mix(in srgb,currentColor 16%,var(--desk-card)));
    clip-path:polygon(0 0,calc(100% - 11px) 0,100% 11px,100% 100%,0 100%)
  }
  .output-placeholder .desk-format::before{
    content:"";position:absolute;top:0;right:0;width:11px;height:11px;
    border-bottom-left-radius:3px;background:currentColor;opacity:.34
  }
  .output-placeholder .desk-format::after{
    content:"";position:absolute;top:11px;left:8px;width:17px;height:2px;
    background:currentColor;opacity:.36;border-radius:2px;box-shadow:0 5px currentColor
  }
}
.is-overview .output-pane.is-current{z-index:1}
.is-overview:not(.is-album) .output-pane.is-current{--tile-frame:0 0 0 1px light-dark(rgb(0 0 0 / 16%),rgb(255 255 255 / 22%))}
.is-overview .output-pane:not(.album-dragging):not(.is-moving):hover{--tile-frame:0 0 0 1px light-dark(rgb(0 0 0 / 18%),rgb(255 255 255 / 24%));--tile-depth:0 0 0 0 transparent}
:root:not([data-input-mode="pointer"]) .output-pane:focus-visible{outline:1.5px solid light-dark(rgb(0 0 0 / 28%),rgb(255 255 255 / 34%));outline-offset:2px;box-shadow:none}
:root[data-input-mode="pointer"] .output-pane:focus-visible{outline:none;box-shadow:none}
.output-pane.drop-target{outline:none;scale:.965;opacity:.76;filter:brightness(.94)}
:root[data-theme="dark"] .output-pane.drop-target{filter:brightness(1.12)}
.output-pane.is-moving{cursor:grabbing;--tile-frame:0 0 0 1px light-dark(rgb(0 0 0 / 14%),rgb(255 255 255 / 22%));box-shadow:var(--tile-frame),0 12px 28px light-dark(rgb(0 0 0 / 12%),rgb(0 0 0 / 42%));z-index:3}
.output-stage:has(.is-moving) iframe{pointer-events:none}
.output-caption,.output-corner,.output-enlarge,.output-cite{display:none;position:absolute;opacity:0;transition:opacity .12s;touch-action:none;user-select:none;-webkit-user-select:none}
.is-overview .output-caption{display:block;left:6px;top:6px;max-width:calc(100% - 66px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:18px;color:white;background:rgba(18,18,18,.52);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 1px 4px rgba(0,0,0,.16),inset 0 0 0 .5px rgba(255,255,255,.16);padding:2px 8px;border-radius:7px;cursor:grab}
.is-album.is-overview .output-pane:not(.is-member) .output-caption{max-width:calc(100% - 40px)}
.output-pane.is-media .output-caption{pointer-events:none}
.is-overview .output-pane:not(.is-media):has(.desk-document[data-loaded]) .desk-document{padding-top:28px;overflow:hidden}
.is-overview .output-pane:not(.is-media):has(.desk-document[data-loaded]) .output-caption{opacity:1;color:var(--ink);font-weight:550;background:var(--bar-surface);box-shadow:var(--ui-specular);inset:0 0 auto;max-width:none;height:28px;line-height:28px;padding:0 58px 0 10px;border-radius:inherit;border-bottom-left-radius:0;border-bottom-right-radius:0;border-bottom:1px solid color-mix(in srgb,var(--border) 72%,transparent);backdrop-filter:none;-webkit-backdrop-filter:none}
.output-board.is-overview .output-pane:not(.is-media) :is(.desk-office-bar,.desk-view-mode,.desk-pager){display:none}
.output-board.is-overview .output-pane:not(.is-media) .desk-office{margin-top:0;overflow:hidden}
.output-board.is-overview .output-pane:not(.is-media) .desk-visual{overflow:hidden;border:0;border-radius:0}
.output-board.is-overview .output-pane:not(.is-media) .desk-table{max-height:none;border:0;border-radius:0;box-shadow:none;overflow:hidden}
.output-board.is-overview .output-pane:not(.is-media) .desk-table table{font-size:10.5px;line-height:1.35}
.output-board.is-overview .output-pane:not(.is-media) .desk-table th{background:var(--desk-card-subtle,var(--sidebar));font-size:10px}
.output-board.is-overview .output-pane:not(.is-media) .desk-table :is(th,td){min-width:0;padding:4px 7px}
.output-board.is-overview .output-pane:not(.is-media) :is(.desk-markdown,.desk-prose,.code-block){border:0;border-radius:0;box-shadow:none;font-size:11px;padding:8px 10px}
.is-overview .output-pane:has(.output-placeholder) .output-caption{display:none}
/* Transparent triangular targets leave the quick-look and player buttons usable. */
.can-resize.is-overview .output-corner,.can-resize .is-media .output-corner{display:block;z-index:2;width:calc(20 * var(--grip));height:calc(20 * var(--grip));clip-path:polygon(0 65%,65% 0,100% 0,100% 100%,0 100%)}
.output-corner[data-corner^=n]{top:calc(-6 * var(--grip))}
.output-corner[data-corner^=s]{bottom:calc(-6 * var(--grip))}
.output-corner[data-corner$=w]{left:calc(-6 * var(--grip))}
.output-corner[data-corner$=e]{right:calc(-6 * var(--grip))}
.output-corner{cursor:nwse-resize}
.output-corner[data-corner=nw]{transform:rotate(180deg)}
.output-pane .output-corner[data-corner=ne]{transform:rotate(-90deg);cursor:nesw-resize}
.output-pane .output-corner[data-corner=sw]{transform:rotate(90deg);cursor:nesw-resize}
.output-pane:is(:hover,:focus-within,:focus-visible,.is-moving):not(:has(.desk-player.is-idle)) :is(.output-caption,.output-enlarge,.output-cite){opacity:1}
.output-board:not(.is-overview) .output-pane>.output-cite{display:none}
.is-overview .output-pane .output-enlarge,.output-pane .output-cite{display:grid;place-items:center;width:23px;height:23px;min-height:0;top:5px;right:5px;padding:4px;border-radius:7px;border:none;color:white;background:rgba(18,18,18,.52);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 1px 4px rgba(0,0,0,.16),inset 0 0 0 .5px rgba(255,255,255,.16);cursor:pointer;z-index:2}
.is-overview:not(.is-album) .output-pane .output-cite{right:32px}
.is-album .output-pane.is-member .output-cite{top:auto;bottom:6px;right:6px}
.output-pane .output-cite:hover,.is-overview .output-pane .output-enlarge:hover{background:rgba(18,18,18,.72)}
.output-pane .desk-player:not(:fullscreen) .player-controls>button:last-child{display:none}
.output-pane>:is(.output-enlarge,.output-cite),.output-pane .desk-player:not(:fullscreen) .player-start{transform:scale(var(--output-ui-scale))}
.output-pane>:is(.output-enlarge,.output-cite){transform-origin:top right}
/* Query the displayed size of a thumbnail. Keep labels and quick look in screen pixels
   without measuring every tile as the canvas zooms. Albums use their normal geometry. */
.output-media-tools{display:contents}
.output-board.is-overview:not(.is-album) .output-media-tools{
  display:block;
  position:absolute;
  top:0;
  left:0;
  width:calc(100% * var(--output-scale));
  height:calc(100% * var(--output-scale));
  transform:scale(calc(1 / var(--output-scale)));
  transform-origin:top left;
  container:media-tools / size;
  pointer-events:none;
}
@container media-tools (max-width:110px) or (max-height:58px){
  .output-media-tools .output-caption{display:none}
}
@container media-tools (max-width:76px) or (max-height:40px){
  .output-pane .output-media-tools .output-cite{display:none}
}
@container media-tools (max-width:48px) or (max-height:40px){
  .output-pane .output-media-tools .output-enlarge{display:none}
}
.output-pane :is(.output-enlarge,.output-cite) svg{width:14px;height:14px}
.output-pane :is(.output-enlarge,.output-cite):focus-visible{opacity:1}
.output-pane :is(.output-enlarge,.output-cite):not(:focus-visible){pointer-events:none}
.output-pane:is(:hover,:focus-within):not(:has(.desk-player.is-idle)) :is(.output-enlarge,.output-cite){pointer-events:auto}
@media(prefers-reduced-motion:no-preference){
 .output-board:not(.is-album) .output-stage:not(.is-resizing) .output-pane:not(.is-moving){transition:transform .21s ease-out,width .21s ease-out,height .21s ease-out,scale .18s cubic-bezier(.22,1,.36,1),opacity .16s ease,filter .16s ease}
}

/* Conversation previews */
@media(prefers-reduced-motion:no-preference){
  .output-pane>.desk-document>:not(.desk-hint){animation:desk-reveal .22s ease-out}
}
@keyframes desk-reveal{from{opacity:.45;transform:translateY(4px) scale(.99)}}
.message-content .reply-media{display:flex;flex-direction:column;width:fit-content;min-width:min(100%,240px);max-width:min(100%,540px);margin:12px 0;border:1px solid light-dark(rgb(0 0 0 / 8%),rgb(255 255 255 / 10%));border-radius:var(--ui-radius-md,14px);background:var(--surface-raised);overflow:hidden;box-shadow:none}
:root[data-theme="dark"] .message-content .reply-media{box-shadow:none}
@media(prefers-reduced-motion:no-preference){
  .message-content .reply-media{transition:border-color .16s var(--ui-ease-out,ease)}
}
.message-content .reply-media:hover{border-color:light-dark(rgb(0 0 0 / 18%),rgb(255 255 255 / 22%));box-shadow:none}
:root[data-theme="dark"] .message-content .reply-media:hover{box-shadow:none}
.message-content .reply-media:has(.desk-player,video){width:min(100%,540px)}
.reply-media .desk-document{overflow:hidden;border-radius:0}
.reply-media .desk-document img{display:block;width:auto;max-width:100%;height:auto;margin:0;object-fit:contain;cursor:pointer}
.reply-media .desk-document :is(video,.desk-player){margin:0;border-radius:0;object-fit:contain}
.reply-media .desk-line{padding:5px 7px;border-top:1px solid var(--border);gap:8px;font-size:12px;background:var(--surface-raised)}
.reply-media-actions{display:inline-flex;align-items:center;gap:2px;flex-shrink:0}
.reply-media .desk-button{min-height:var(--ui-h-sm,28px);padding:4px 7px;font-size:12px}
.reply-media>.desk-line>.desk-button:first-child{color:var(--ink);font-weight:500}
.reply-media-actions .desk-button{color:var(--muted)}
.reply-media-actions .desk-button:hover{color:var(--ink)}
.reply-media>.desk-line>.desk-button:first-child span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.reply-media .desk-document[aria-busy=true]:empty {
  min-height:88px;
  background:var(--surface-subtle);
}
:is(.reply-media,.output-pane) .preview-error {
  container: preview-error / inline-size;
  flex:1;
  gap:8px;
  justify-content:center;
  align-content:center;
  flex-wrap:wrap;
  background:var(--surface-subtle);
  border-top:0;
}
.reply-media .preview-error { min-height:84px; padding:12px; }
.preview-error .desk-hint { margin:0; padding:0; color:var(--muted); }
.preview-error .desk-button.preview-retry {
  justify-content:center;
  font-size:12px;
  color:var(--accent-strong);
  background:var(--surface-raised);
  box-shadow:inset 0 0 0 1px var(--border);
  pointer-events:auto;
}
.preview-error .preview-retry>.ui-icon { color:inherit; }
.preview-error .preview-retry:hover { background:var(--surface-hover); }
.preview-error .preview-retry:focus-visible { box-shadow:var(--ui-focus-ring); }
@container preview-error (max-width:245px) {
  .preview-error .desk-hint { display:none; }
}
@container preview-error (max-width:146px) {
  .preview-retry span { display:none; }
  .preview-retry { min-width:30px; }
}
.reply-media .desk-button:last-child { flex-shrink:0; }
@media (pointer:coarse) {
  #workbench .desk-preview-title .desk-output-modes[role="group"]{grid-auto-columns:40px}
  #workbench .desk-preview-title .desk-output-modes[role="group"]::before{width:40px}
  #workbench .desk-preview-title .desk-output-modes[role="group"]:has(>:nth-child(2)[aria-pressed="true"])::before{transform:translateX(42px)}
  #workbench .desk-preview-title .desk-output-modes[role="group"]:has(>:nth-child(3)[aria-pressed="true"])::before{transform:translateX(84px)}
  #workbench .desk-preview-title .desk-output-modes[role="group"] .desk-button,
  #workbench .desk-preview-title .desk-button,
  #workbench .output-zoom button,
  #workbench .album-tools button,
  #workbench .album-tools .album-swap{min-width:40px;height:40px;min-height:40px}
  #workbench .desk-preview-title .desk-button .ui-icon{width:17px;height:17px}
  #workbench .desk-preview-title .desk-output-modes[role="group"]{border-radius:13px}
  #workbench .desk-preview-title .desk-output-modes .desk-button{border-radius:11px}
  .output-zoom:not([hidden]){height:44px;padding-inline:2px;gap:2px}
  #workbench .output-zoom button{font-size:20px}
  .output-zoom .output-zoom-slider{height:40px}
  .output-zoom-slider::-webkit-slider-thumb{width:18px;height:18px}
  .output-zoom-slider::-moz-range-thumb{width:18px;height:18px}
  .reply-media .desk-button,.preview-error .preview-retry { min-height:40px; min-width:40px; }
  .output-board .output-filter,.output-board .album-type,.output-board .album-version { height:40px; }
  .album-options .desk-button { min-height:40px; }
}
`;
