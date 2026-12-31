/** Shared Chat and Task model chooser. */
export const WEB_UI_PICKER_STYLES = String
  .raw`#modelSelectTrigger {
  display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;max-width:min(310px,100%);
  margin:0;border:0;background:transparent;box-shadow:none;color:var(--muted);
  font:400 12px/1 var(--font-sans);height:var(--ui-h-sm,28px);padding:0 8px;
  border-radius:var(--ui-radius-sm);cursor:pointer;pointer-events:auto;white-space:nowrap;overflow:hidden;
  transition:background-color 140ms ease,color 140ms ease,transform 140ms var(--ui-ease-spring,ease);
}
#modelSelectTrigger:hover:enabled,#modelSelectTrigger[aria-expanded=true] {
  background:var(--selection-tint);color:var(--accent-strong)
}
#modelSelectTrigger:active:not(:disabled) {transform:scale(0.98)}
#modelSelectTrigger span {overflow:hidden;text-overflow:ellipsis}
#modelSelectTrigger img {flex:none;width:15px;height:15px;object-fit:contain}

#modelPicker {position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:none;background:none;color:var(--ink);overflow:auto;overscroll-behavior:contain;user-select:none;outline:none;
--glass:rgba(255,255,255,.64);
--shine:linear-gradient(146deg,rgba(255,255,255,.88),rgba(255,255,255,.18) 46%,rgba(255,255,255,.46) 96%);
--glint:inset 0 1.5px 0 rgba(255,255,255,.96),inset 0 0 0 1px rgba(255,255,255,.64),0 0 0 .5px rgba(28,25,23,.095);
--lift:0 2px 6px -1px rgba(28,25,23,.065),0 12px 30px -10px rgba(28,25,23,.14),0 24px 48px -20px rgba(28,25,23,.08);
--tint-mix:28%;--number-base:#22201e;
--frost:blur(24px) saturate(1.9);
--mist:radial-gradient(ellipse 88% 76% at 50% 44%,rgb(218 214 206 / .20),rgb(198 194 186 / .30));
--beam:linear-gradient(115deg,transparent 20%,#fff9 45%,#fff0 66%);
--row:104px;--gap:17px;--ball:38px;--visible:calc(var(--row)*3 + var(--gap)*2 + 64px);scrollbar-width:none;
--ease:cubic-bezier(.22,1,.36,1)}
#modelPicker::backdrop {background:none}
/* A native dialog is in the top layer. Frost the app once, beneath the modal. */
#mp-veil {position:fixed;inset:0;background:var(--mist);pointer-events:none}
.app-window {transition:filter 180ms ease}
body:has(#modelPicker[open]:not(.leaving)) .app-window {filter:blur(9px) saturate(1.24)}
:root[data-theme="dark"] body:has(#modelPicker[open]:not(.leaving)) .app-window {filter:blur(10px) saturate(1.16)}
@media(prefers-color-scheme:dark){
 :root:not([data-theme="light"]) body:has(#modelPicker[open]:not(.leaving)) .app-window {filter:blur(10px) saturate(1.16)}
}
#modelSelectTrigger:focus {outline:none}
:root[data-input-mode="keyboard"] #modelSelectTrigger:focus {
 outline:2px solid color-mix(in srgb,var(--accent) 55%,transparent);outline-offset:-1px;
}
#modelSelectTrigger img[data-mark=openai] {transform:scale(1.65)}

#mp-space {
 position:relative;display:grid;align-items:center;pointer-events:none;
 width:min(744px,calc(100vw - 50px));grid-template-columns:196px minmax(0,1fr);gap:52px;
 margin:max(52px,calc(50dvh - var(--visible)/2 + 10px)) auto 12px;
}
#mp-media {
 position:absolute;top:calc(50% - 10px);left:calc(100% + 22px);translate:0 -50%;
 display:grid;gap:20px;z-index:6;justify-items:center;
}
#modelPicker #mp-media button {display:grid;place-items:center;position:relative;width:38px;height:38px;border-radius:50%;color:var(--ink);-webkit-backdrop-filter:var(--frost);backdrop-filter:var(--frost)}
#modelPicker #mp-media button svg {width:18px;height:18px}
@media(prefers-reduced-motion:no-preference) {
 #modelPicker #mp-media button {transition:color .16s,background-color .2s}
 #modelPicker #mp-media button:active svg {scale:.82}
 #modelPicker #mp-media button svg {transition:scale .08s var(--ease)}
 #modelPicker .tile .tick {transition:opacity .14s,scale .22s cubic-bezier(.23,1.48,.48,1)}
 #modelPicker .tile .tick path {stroke-dasharray:22;transition:stroke-dashoffset .19s var(--ease) .03s}
}
#modelPicker .tile:not([aria-current]) .tick {opacity:0;scale:.55}
#modelPicker .tile:not([aria-current]) .tick path {stroke-dashoffset:22}
#modelPicker .tile .follow {position:absolute;right:12px;top:11px;width:18px;height:18px;color:var(--accent-strong);stroke-width:1.9}
#modelPicker #mp-media button[aria-pressed=true] {background:var(--shine),color-mix(in srgb,var(--accent) 16%,var(--glass));color:var(--accent-strong);box-shadow:var(--glint),var(--lift),inset 0 0 0 1px color-mix(in srgb,var(--accent) 34%,transparent)}
#modelPicker #mp-media button[aria-pressed=true] svg{stroke-width:2.15}
#modelPicker #mp-media button.pinned::after {content:"";position:absolute;right:1px;top:2px;width:6px;height:6px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 2px var(--surface-raised)}
:root:not([data-input-mode="pointer"]) #modelPicker #mp-media button:focus-visible {outline:none;box-shadow:var(--glint),var(--lift),var(--ui-focus-ring,0 0 0 1.5px color-mix(in srgb,var(--accent) 44%,transparent))}
:root[data-input-mode="pointer"] #modelPicker #mp-media button:focus-visible {outline:none}
@media(hover:hover){#modelPicker #mp-media button:hover{color:var(--accent-strong);background:var(--shine),color-mix(in srgb,var(--ink) 4%,var(--glass));box-shadow:var(--glint),0 4px 12px -4px light-dark(rgb(28 25 23 / 14%),rgb(0 0 0 / 48%))}}
@media(hover:hover) and (prefers-reduced-motion:no-preference){#modelPicker #mp-media button:hover{transform:scale(1.07)}}
@media(min-width:706px){
 /* The provider list can be taller than the deck. Keep the deck and its controls on one axis. */
 #mp-space {width:min(744px,calc(100vw - 108px));translate:-24px 0;grid-template-rows:var(--visible)}
}
#mp-cards.few .tile.last-single {grid-column:1/-1;justify-self:center;width:calc(50% - 11px)}
#modelPicker button,#modelPicker input {
 -webkit-appearance:none;appearance:none;cursor:pointer;background:none;color:inherit;
 font:inherit;border:0;outline:0;box-shadow:none;min-width:0;padding:0;margin:0;pointer-events:auto;touch-action:manipulation
}
#modelPicker [hidden]{display:none!important}
#modelPicker button:focus-visible {outline:none}
:root[data-input-mode="keyboard"] #modelPicker button:not(.brand,.tile):focus-visible {outline:2px solid var(--muted);outline-offset:2px}
:root[data-input-mode="keyboard"] #modelPicker :is(.brand,.tile):focus {
 outline:2px solid color-mix(in srgb,var(--ink-strong) 46%,transparent);outline-offset:2px;z-index:2;
 box-shadow:var(--glint),0 8px 20px -8px #36271e40;
}
@media(prefers-reduced-motion:no-preference){
 :root[data-input-mode="keyboard"] #modelPicker :is(.brand,.tile):focus {translate:0 -2px}
}
@media(forced-colors:active){
 :root[data-input-mode="keyboard"] #modelPicker :is(.brand,.tile):focus {outline-color:Highlight}
}
#modelPicker svg {width:16px;height:16px;flex:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:1.7;fill:none}
#modelPicker .paper {
 background:var(--shine),var(--glass);
 box-shadow:var(--glint),var(--lift);
 border:0;
 transition:translate .16s var(--ease),transform .29s var(--ease),box-shadow .24s,background-color .24s
}
#modelPicker :is(.brand,#mp-finder,.lit,.flight,#mp-empty){
 -webkit-backdrop-filter:var(--frost);backdrop-filter:var(--frost)
}
#modelPicker :is(.tile,.brand)::after {
 content:'';position:absolute;inset:0;pointer-events:none;border-radius:inherit;
 background:var(--beam);background-size:210% 100%;background-position:110% 0;
 opacity:.22;transition:background-position .56s var(--ease)
}
@media(hover:hover){
 #modelPicker .brand:hover::after{background-position:-20% 0}
}
#mp-brands {display:grid;gap:11px;align-content:safe center;grid-template-columns:minmax(0,1fr);margin-bottom:17px}
@property --mp-wash {syntax:"<percentage>";inherits:false;initial-value:0%}
#modelPicker .brand {
 --mp-wash:0%;
 transition-property:transform,box-shadow,background-color,--mp-wash,translate;
 transition-duration:.29s,.24s,.24s,.26s;
 background:var(--shine),linear-gradient(118deg,transparent,color-mix(in srgb,var(--tone) var(--mp-wash),transparent) 88%),var(--glass);
 display:flex;align-items:center;position:relative;white-space:nowrap;gap:11px;padding-inline:15px;
 height:51px;border-radius:18px;font-size:13.5px;letter-spacing:-.18px;font-weight:400;
 transform:translateX(var(--bend));color:var(--ink-strong)
}
#modelPicker .brand img {width:21px;height:21px;object-fit:contain;flex:none}
#modelPicker .brand img[data-mark=openai] {transform:scale(1.7)}
#modelPicker .brand img[data-mark=huggingface] {transform:scale(1.2)}
#modelPicker .brand small {font-variant-numeric:tabular-nums;margin-left:auto;font-size:11.5px;letter-spacing:0;font-weight:400;color:var(--muted)}
#mp-brands [data-brand="deepseek"] {--tone:#537dff}
#mp-brands [data-brand="openrouter"] {--tone:#ea9838}
#mp-brands [data-brand="vertex"] {--tone:#9381dc}
#mp-brands [data-brand="huggingface"] {--tone:#eab719}
#mp-brands [data-brand="openai"] {--tone:#7993a3}
#mp-brands [data-brand="hearth"] {--tone:#198d9f}
:is(#modelPicker,#modelSelectTrigger) .hearth-dark {display:none}
:root[data-theme="dark"] :is(#modelPicker,#modelSelectTrigger) .hearth-light {display:none}
:root[data-theme="dark"] :is(#modelPicker,#modelSelectTrigger) .hearth-dark {display:block}
@media(prefers-color-scheme:dark){
 :root:not([data-theme="light"]) :is(#modelPicker,#modelSelectTrigger) .hearth-light {display:none}
 :root:not([data-theme="light"]) :is(#modelPicker,#modelSelectTrigger) .hearth-dark {display:block}
}
#modelPicker .brand:hover {transform:translateX(calc(var(--bend) + 4px)) scale(1.015);box-shadow:var(--glint),0 4px 10px -3px light-dark(rgb(28 25 23 / 8%),rgb(0 0 0 / 36%)),0 14px 30px -12px light-dark(rgb(28 25 23 / 16%),rgb(0 0 0 / 54%))}
#modelPicker .brand[aria-pressed=true] {
 transform:translateX(calc(var(--bend) + 8px));
 --mp-wash:var(--tint-mix);
 font-weight:625;box-shadow:var(--glint),var(--lift),inset 0 0 0 1px color-mix(in srgb,var(--tone) 34%,transparent),0 8px 22px -12px color-mix(in srgb,var(--tone) 24%,transparent)
}
#modelPicker .brand[aria-pressed=true] small {color:color-mix(in srgb,var(--tone) 42%,var(--number-base));font-weight:555}
#modelPicker .brand[aria-pressed=true]::before {opacity:1;scale:1}
#modelPicker .brand::before {
 opacity:0;scale:.4;transition:opacity .18s,scale .22s var(--ease);
 content:'';position:absolute;right:42px;top:calc(50% - 3px);width:6px;height:6px;border-radius:50%;
 background:var(--tone);
 box-shadow:none
}
#mp-deck {position:relative;min-width:0}
#modelPicker #mp-finder {
 position:absolute;z-index:5;top:calc(5px - var(--ball));right:3px;pointer-events:auto;cursor:text;
 display:flex;align-items:center;justify-content:flex-end;overflow:hidden;
 height:var(--ball);width:var(--ball);border-radius:30px;color:var(--ink);border:0;
 box-shadow:var(--glint),var(--lift);
 transition:width 310ms cubic-bezier(.2,.82,.16,1),box-shadow .16s
}
#modelPicker #mp-finder.expanded {width:min(296px,100%)}
#modelPicker #mp-finder:focus-within {box-shadow:var(--glint),var(--lift),inset 0 0 0 1px light-dark(rgb(28 25 23 / 20%),rgb(255 255 255 / 26%))}
#modelPicker #mp-lens {width:var(--ball);height:var(--ball);display:grid;place-items:center;border-radius:50%;flex:none}
#modelPicker #mp-lens:focus-visible {outline-offset:-3px}
#modelPicker #mp-lens svg {height:18px;width:18px}
@media(prefers-reduced-motion:no-preference){
 #modelPicker #mp-lens svg {transition:transform 180ms ease}
 #modelPicker #mp-lens:hover svg {transform:scale(1.08)}
 #modelPicker :is(#mp-lens,#mp-clear):active svg {scale:.82}
}
#mp-query {display:flex;align-items:center;min-width:0;flex:1;overflow:hidden}
#modelPicker #mp-filter {cursor:text;box-shadow:none!important;outline:none!important;height:var(--ball);font-size:13px;flex:1;min-width:0;margin-left:16px}
#mp-filter::placeholder {color:var(--muted);opacity:.84}
#mp-filter::-webkit-search-cancel-button {display:none}
#modelPicker #mp-clear {height:24px;display:grid;place-items:center;width:24px;flex:none;color:var(--muted);border-radius:50%}
#modelPicker #mp-clear:hover {background:var(--surface-subtle)}
#mp-stream {
 pointer-events:auto;position:relative;margin:0 -19px;height:var(--visible);padding:22px 19px 42px;
 overflow:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:none;outline:none;
 scroll-padding-block:26px 44px;overflow-anchor:none;
}
#mp-stream,#mp-brands {
 --fadein:0px;--fadeout:0px;
 -webkit-mask-image:linear-gradient(transparent,black var(--fadein),black calc(100% - var(--fadeout)),transparent);
 mask-image:linear-gradient(transparent,black var(--fadein),black calc(100% - var(--fadeout)),transparent)
}
#modelPicker .departing {position:absolute;inset:0 -19px;overflow:hidden;pointer-events:none;z-index:1;-webkit-mask-image:linear-gradient(transparent,#000 24px,#000 calc(100% - 38px),transparent);mask-image:linear-gradient(transparent,#000 24px,#000 calc(100% - 38px),transparent)}
#modelPicker .departing .tile {position:absolute;pointer-events:none;transition:none}
@media(max-width:705px){#modelPicker .departing {inset:0 -14px}}
#mp-stream.more,#mp-brands.more {--fadeout:46px}
#mp-stream.scrolled,#mp-brands.scrolled {--fadein:34px}
#mp-stream::-webkit-scrollbar,#modelPicker::-webkit-scrollbar {display:none;width:0;height:0}
#mp-cards {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--gap) 21px;align-content:start}
#mp-cards.few {align-content:center;min-height:100%}
#modelPicker .tile {
 --tilt:0deg;--dx:0px;--tint:12%;
 position:relative;isolation:isolate;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:8px;
 text-align:left;overflow:hidden;height:var(--row);padding:12px 18px 15px;
 border-radius:19px;transform:translateX(var(--dx)) rotate(var(--tilt));
 background:var(--shine),radial-gradient(ellipse 84% 146% at 102% 104%,color-mix(in srgb,var(--dye) var(--tint),transparent),transparent 90%),var(--glass);
}
#mp-cards .tile[data-pose="1"]{--tilt:-1.8deg;--dx:3px}
#mp-cards .tile[data-pose="2"]{--tilt:1.4deg;--dx:1px}
#mp-cards .tile[data-pose="3"]{--tilt:-.35deg;--dx:-6px}
#mp-cards .tile[data-pose="4"]{--tilt:.65deg;--dx:5px}
#mp-cards .tile[data-pose="5"]{--tilt:1.45deg;--dx:2px}
#mp-cards .tile[data-pose="0"]{--tilt:-1.15deg;--dx:-1px}
#modelPicker .tile[aria-current=true] {--tint:20%;box-shadow:var(--glint),var(--lift),inset 0 0 0 1.2px color-mix(in srgb,var(--dye) 42%,transparent),0 8px 22px -14px color-mix(in srgb,var(--dye) 28%,transparent)}
#modelPicker .tile > * {pointer-events:none}
#modelPicker .tile small {
 display:flex;gap:7px;align-items:center;font-size:11.5px;font-weight:400;letter-spacing:.08px;color:var(--muted);
 max-width:90%;white-space:nowrap;overflow:hidden
}
#modelPicker .tile small span {min-width:0;overflow:hidden;text-overflow:ellipsis}
#modelPicker .tile small em {flex:none}
#modelPicker .tile.wide strong {font-size:15px}
#modelPicker .tile strong {
 max-width:100%;font-size:16.5px;font-weight:590;line-height:1.2;letter-spacing:-.42px;color:var(--ink-strong);
 overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden
}
#modelPicker .tile.long strong {font-size:14px;letter-spacing:-.16px}
#modelPicker .tile em {
 font:500 10px/1.45 var(--font-sans);color:var(--ink);background:color-mix(in srgb,var(--dye) 11%,transparent);
 border-radius:5px;padding:0 5px;letter-spacing:.12px
}
#modelPicker .tile .tick {position:absolute;right:13px;top:12px;width:17px;height:17px;border-radius:50%;background:var(--ink);color:var(--surface-raised);padding:2px;stroke-width:2.4}
#modelPicker .tile::before {
 content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;background:var(--art) right bottom / auto 86% no-repeat;
 opacity:.49;
 -webkit-mask-image:linear-gradient(111deg,transparent 57%,#0002 64%,#000 86%);
 mask-image:linear-gradient(111deg,transparent 57%,#0002 64%,#000 86%)
}
#modelPicker .tile.long::before,#modelPicker .tile.wide::before {-webkit-mask-image:linear-gradient(137deg,transparent 61%,#0001 71%,#000 91%);mask-image:linear-gradient(137deg,transparent 61%,#0001 71%,#000 91%)}
#modelPicker .tile.long::before {opacity:.38}
#modelPicker .tile.flight {position:fixed;z-index:22;pointer-events:none;transition:none}
@media(hover:hover) and (prefers-reduced-motion:no-preference){
 #modelPicker #mp-cards .tile {transition:scale .18s var(--ease),box-shadow .16s var(--ease),background-color .16s ease}
 #modelPicker #mp-cards .tile:hover {z-index:2;scale:1.028;box-shadow:var(--glint),0 4px 10px -3px light-dark(rgb(28 25 23 / 7%),rgb(0 0 0 / 34%)),0 16px 32px -12px light-dark(rgb(28 25 23 / 16%),rgb(0 0 0 / 54%))}
 #modelPicker #mp-cards .tile:active {scale:.98;box-shadow:var(--glint),var(--lift);transition-duration:70ms}
 #modelPicker :where(#mp-cards) .tile::after {
  background:radial-gradient(ellipse 55% 92% at var(--light-x,50%) var(--light-y,50%),color-mix(in srgb,var(--dye) 11%,transparent),transparent);
  opacity:0;transition:opacity .18s var(--ease)
 }
 #modelPicker :where(#mp-cards) .tile:hover::after {opacity:1}
}
#mp-empty {grid-column:1/-1;text-align:center;color:var(--muted);border-radius:18px;padding:22px;font-size:13px}
#modelPicker #mp-reset {display:block;margin:10px auto 0;color:var(--accent);font-size:12px}
#modelPicker.leaving,#modelPicker.leaving * {pointer-events:none}
@media(prefers-color-scheme:dark){
 :root:not([data-theme="light"]) #modelPicker {
  --glass:rgba(46,43,39,.54);--tint-mix:30%;--number-base:#f5f2ed;
  --mist:radial-gradient(ellipse 84% 72% at 50% 42%,rgb(16 15 14 / .24),rgb(10 9 8 / .38));
  --frost:blur(26px) saturate(1.7);
  --shine:linear-gradient(144deg,rgba(255,252,246,.16),rgba(255,250,242,.03) 48%,rgba(255,250,242,.08));
  --glint:inset 0 1px 0 rgba(255,252,246,.24),inset 0 0 0 .5px rgba(255,250,244,.12),0 0 0 .5px rgba(0,0,0,.36);
  --lift:0 2px 8px -2px rgba(0,0,0,.28),0 14px 32px -12px rgba(0,0,0,.48);
  --beam:linear-gradient(115deg,transparent 20%,#fffaea34 45%,transparent 66%)
 }
 :root:not([data-theme="light"]) #modelPicker .brand img.mono,:root:not([data-theme="light"]) #modelSelectTrigger img.mono{filter:invert(1)}
 :root:not([data-theme="light"]) #modelPicker .tile::before{filter:brightness(1.4)}
 :root:not([data-theme="light"]) #modelPicker .brand small,:root:not([data-theme="light"]) #modelPicker .tile small{color:#d6cfc6}
}

 :root[data-theme="dark"] #modelPicker {
  --glass:rgba(46,43,39,.54);--tint-mix:30%;--number-base:#f5f2ed;
  --mist:radial-gradient(ellipse 84% 72% at 50% 42%,rgb(16 15 14 / .24),rgb(10 9 8 / .38));
  --frost:blur(26px) saturate(1.7);
  --shine:linear-gradient(144deg,rgba(255,252,246,.16),rgba(255,250,242,.03) 48%,rgba(255,250,242,.08));
  --glint:inset 0 1px 0 rgba(255,252,246,.24),inset 0 0 0 .5px rgba(255,250,244,.12),0 0 0 .5px rgba(0,0,0,.36);
  --lift:0 2px 8px -2px rgba(0,0,0,.28),0 14px 32px -12px rgba(0,0,0,.48);
  --beam:linear-gradient(115deg,transparent 20%,#fffaea34 45%,transparent 66%)
 }
 :root[data-theme="dark"] #modelPicker .brand img.mono,:root[data-theme="dark"] #modelSelectTrigger img.mono{filter:invert(1)}
 :root[data-theme="dark"] #modelPicker .tile::before{filter:brightness(1.4)}
 :root[data-theme="dark"] #modelPicker .brand small,:root[data-theme="dark"] #modelPicker .tile small{color:#d6cfc6}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))) {
 #modelPicker {--glass:color-mix(in srgb,var(--surface-raised) 86%,transparent)}
}
@media(prefers-reduced-transparency:reduce) {
 #modelPicker {--glass:var(--surface-raised);--frost:none;--tint-mix:24%}
 #mp-veil {background:var(--canvas)}
 body:has(#modelPicker[open]:not(.leaving)) .app-window {filter:none}
}
@media(forced-colors:active){
 #modelPicker .brand[aria-pressed=true],#modelPicker .tile[aria-current=true] {text-decoration:underline}
}
@media(max-width:810px){
 #mp-space {grid-template-columns:181px minmax(0,1fr);gap:34px}
 #modelPicker .brand {padding-inline:12px;gap:9px}
 #modelPicker .tile {padding-inline:14px}
 #modelPicker .tile strong {font-size:15px}
 #mp-cards {column-gap:17px}
}
@media(max-width:705px) {
 #modelPicker {--ball:35px;--row:91px;--gap:12px}
 #mp-space {width:min(466px,calc(100% - 32px));grid-template-columns:100%;gap:12px;margin:max(16px,min(100dvh - 526px,50dvh - 212px)) auto 16px}
 #mp-brands {grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;align-content:start;margin:0}
 #modelPicker #mp-brands .brand {height:61px;transform:none;flex-direction:column;justify-content:center;gap:4px;padding:0;font-size:11.5px;letter-spacing:-.2px;border-radius:15px}
 #modelPicker .brand img {width:19px;height:19px}
 #modelPicker .brand small {display:none}
 #modelPicker .brand[aria-pressed=true]::before {right:11px;top:11px}
 #mp-deck {margin-right:50px;padding-top:0;height:var(--visible);--visible:clamp(166px,calc(100dvh - 194px),358px)}
 #mp-deck:has(#mp-finder:not([hidden])) {padding-top:40px}
 #mp-media {left:calc(100% + 12px);top:56px;gap:16px}
 #mp-deck:has(#mp-finder:not([hidden])) #mp-stream {max-height:calc(var(--visible) - 40px)}
 #modelPicker #mp-media button:before {content:"";position:absolute;inset:-3px}
 #modelPicker #mp-finder {right:0;top:3px}
 #mp-stream {height:auto;max-height:var(--visible);margin-inline:-14px;padding:10px 14px 20px;scroll-padding-block:20px 28px}
 #mp-cards {column-gap:12px}
 #mp-cards.few {align-content:start;min-height:0}
 #modelPicker .tile {height:var(--row);gap:7px;transform:none;border-radius:16px;padding-inline:12px}
 #modelPicker .tile small {font-size:10.5px;gap:4px;max-width:100%}
 #modelPicker .tile:is([aria-current],:has(.follow)) small {max-width:calc(100% - 18px)}
 #modelPicker .tile strong,#modelPicker .tile.wide strong {font-size:14px}
 #modelPicker .tile.long strong {font-size:12px}
 #modelPicker .tile::before {background-size:auto 74%;opacity:.38;-webkit-mask-image:linear-gradient(129deg,transparent 47%,#0002 65%,#000 90%);mask-image:linear-gradient(129deg,transparent 47%,#0002 65%,#000 90%)}
 #modelPicker .tile :is(.tick,.follow) {right:9px;top:9px;width:15px;height:15px}
}
@media(max-width:360px){
 #modelPicker .tile {padding:10px;gap:4px}
 #modelPicker .tile.long strong {font-size:11px}
 #modelPicker #mp-brands .brand {font-size:10.75px}
}
@media(max-height:540px) and (min-width:706px) {
 #modelPicker .tile.long {padding-block:7px;gap:4px}
 #modelPicker .tile.long strong {font-size:13px}
 #modelPicker {--row:85px;--gap:13px;--ball:34px}
 #mp-space {margin:38px auto 0;--visible:min(345px,calc(100dvh - 44px))}
 #mp-brands {gap:7px;margin:0}
 #modelPicker .brand {height:clamp(36px,calc((100dvh - 92px)/6),45px)}
}
@media(prefers-reduced-motion:reduce) {#modelPicker *, .app-window {transition:none!important;animation:none!important}#modelSelectTrigger:active:not(:disabled),#composer #effortSelectTrigger:active:not(:disabled),:is(#permissionSelectMenu,#effortSelectMenu) .select-option:active:not(:disabled){transform:none!important}}

#modelPicker {--tone:#8c839b}
#modelPicker .brand-name {font:inherit;letter-spacing:inherit;overflow:hidden;text-overflow:ellipsis}
#modelPicker .brand small {flex:none}
#modelPicker .brand[aria-pressed=true] small {padding-left:12px;position:relative}
@media(min-width:706px){
 #modelPicker .brand {gap:8px;padding-inline:12px}
 #modelPicker .brand::before {display:none}
 #modelPicker .brand[aria-pressed=true] small::before {content:'';position:absolute;left:0;top:calc(50% - 3px);width:6px;height:6px;border-radius:50%;background:var(--tone);box-shadow:0 1px 4px color-mix(in srgb,var(--tone),transparent 48%)}
}
#mp-brands {max-height:min(435px,calc(100dvh - 94px));overflow:auto;overscroll-behavior:contain;scroll-padding-block:36px 48px;scrollbar-width:none;padding:16px 21px;margin-inline:-21px;pointer-events:auto}
#mp-brands::-webkit-scrollbar {display:none;width:0;height:0}
#modelPicker .brand {width:100%;min-width:0}
#modelPicker .brand .mark-fallback,#modelSelectTrigger .mark-fallback {flex:none;display:grid;place-items:center;border-radius:6px;width:19px;height:19px;background:var(--surface-subtle);font-size:11px;font-weight:650}
#modelSelectTrigger .mark-fallback {width:16px;height:16px}
#modelSelectTrigger:disabled {opacity:.6;cursor:default}
#composer .composer-models {gap:6px;flex-wrap:nowrap;align-items:center;justify-content:flex-end}
#composer .effort-control {flex:none}
#composer .effort-control[hidden],body[data-mode=chat] .topbar-actions .access-control {display:none!important}
.topbar-actions #permissionSelectTrigger,#composer #effortSelectTrigger {display:inline-flex;gap:5px;align-items:center;padding:0 8px;height:var(--ui-h-sm,28px);min-height:0;border:none;box-shadow:none;border-radius:var(--ui-radius-sm,10px);font-size:12px;line-height:1;color:var(--muted);background:none;white-space:nowrap;transition:background-color 140ms var(--ui-ease-spring,ease),color 140ms ease,transform 140ms var(--ui-ease-spring,ease)}
.topbar-actions #permissionSelectTrigger {position:relative;isolation:isolate;background:transparent}
.topbar-actions #permissionSelectTrigger.danger-mode {color:light-dark(#b05a2e,#e59b6d)}
.topbar-actions #permissionSelectTrigger::before {content:"";position:absolute;inset:50% 0 auto;height:24px;transform:translateY(-50%);border-radius:999px;z-index:-1;pointer-events:none;transition:background-color 140ms ease}
.topbar-actions #permissionSelectTrigger.danger-mode::before {background:light-dark(rgb(184 102 48 / 7.5%),rgb(229 155 109 / 11%))}
@media (hover:hover) {
 .topbar-actions #permissionSelectTrigger:hover::before {background:color-mix(in srgb,currentColor 10%,transparent)}
}
.topbar-actions #permissionSelectTrigger:active::before {background:color-mix(in srgb,currentColor 15%,transparent)}
#composer #effortSelectTrigger:hover {background-color:var(--surface-subtle);color:var(--ink-strong)}
#composer #effortSelectTrigger[aria-expanded=true] {background-color:color-mix(in srgb,var(--accent-soft) 65%,transparent);color:var(--accent-strong)}
:root:not([data-input-mode="pointer"]) #composer #effortSelectTrigger:focus-visible {outline:1.5px solid var(--accent);outline-offset:1px}
#composer #effortSelectTrigger:active:not(:disabled) {transform:scale(0.98)}
#permissionSelectMenu,#effortSelectMenu {min-width:152px;padding:6px;border-radius:var(--ui-radius-md,14px);animation:popover-settle 120ms var(--ui-ease-spring,cubic-bezier(0.22,1,0.36,1)) both}
:is(#permissionSelectMenu,#effortSelectMenu)[data-placement=bottom] {--menu-offset:-3px;transform-origin:top left}
@keyframes popover-settle {from{opacity:0;transform:translateY(var(--menu-offset,3px)) scale(.985)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce) {
  #permissionSelectMenu,#effortSelectMenu {animation:none}
}
:is(#permissionSelectMenu,#effortSelectMenu) .select-option {min-height:var(--ui-h-md,30px);padding-inline:10px 26px;border-radius:var(--ui-radius-sm,10px);gap:9px;transition:background-color 140ms var(--ui-ease-spring,ease),color 140ms ease,transform 140ms var(--ui-ease-spring,ease)}
:is(#permissionSelectMenu,#effortSelectMenu) .select-option:active:not(:disabled) {transform:scale(0.98)}
#effortSelectMenu {min-width:0;padding:5px;border-radius:13px;transform-origin:bottom right}
#effortSelectMenu[data-placement=bottom] {transform-origin:top right}
#effortSelectMenu .select-option {border-radius:8px}
#effortSelectMenu .select-option[aria-selected=true] {background:transparent;color:var(--accent-strong);font-weight:500}
#effortSelectMenu .select-option:is(:hover,:focus-visible) {background:var(--selection-tint)}
#effortSelectMenu .select-option[aria-selected=true]::after {color:currentColor}
:root[data-input-mode="pointer"] :is(#permissionSelectTrigger,#effortSelectTrigger,#modelSelectTrigger):focus-visible,
:root[data-input-mode="pointer"] :is(#permissionSelectMenu,#effortSelectMenu) .select-option:focus-visible {outline:none;box-shadow:none}
.topbar-actions .access-icon,#permissionSelectMenu .select-option::before {width:16px;height:16px}
.topbar-actions .access-icon, .full-access-copy .full-access-mark, #permissionSelectMenu .select-option::before {content:"";flex:none;background:currentColor;mask:var(--access-symbol) center/contain no-repeat;-webkit-mask:var(--access-symbol) center/contain no-repeat}
:is(#permissionSelectMenu [data-value],#permissionSelectTrigger,.full-access-mark)[data-value="strict"] {--access-symbol:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 15v2'/%3E%3C/svg%3E")}
:is(#permissionSelectMenu [data-value],#permissionSelectTrigger,.full-access-mark)[data-value="normal"] {--access-symbol:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 3l8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6Z M8.5 12l2.5 2.5 4.5-5'/%3E%3C/svg%3E")}
:is(#permissionSelectMenu [data-value],#permissionSelectTrigger,.full-access-mark)[data-value="auto"] {--access-symbol:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0M12 15v2'/%3E%3C/svg%3E")}
:is(#permissionSelectMenu [data-value],#permissionSelectTrigger,.full-access-mark)[data-value="plan"] {--access-symbol:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M8 4H5v17h14V4h-3M9 2h6v5H9zM9 11h6m-6 5h4'/%3E%3C/svg%3E")}

#permissionSelectMenu {
  grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:1fr;
  gap:4px;min-width:0;max-width:none;padding:6px;border-radius:14px;
  background:light-dark(rgb(255 254 252 / 97.5%),rgb(34 31 28 / 96.5%));
  -webkit-backdrop-filter:blur(28px) saturate(1.55);
  backdrop-filter:blur(28px) saturate(1.55);
  border:1px solid light-dark(rgb(28 25 23 / 10%),rgb(255 248 238 / 13%));
  box-shadow:inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 252 246 / 13%)),0 2px 10px -2px light-dark(rgb(28 25 23 / 7%),rgb(0 0 0 / 36%)),0 14px 32px -10px light-dark(rgb(28 25 23 / 12%),rgb(0 0 0 / 50%));
}
#permissionSelectMenu[data-placement=bottom] {transform-origin:top right}
#permissionSelectMenu .select-option {
  --tone:var(--accent-strong);
  display:grid;grid-template-columns:16px minmax(0,1fr);align-content:start;align-items:center;
  padding:10px 11px;gap:4px 7px;border-radius:9.5px;min-height:54px;
  background:transparent;color:var(--ink-strong);font-size:12.5px;font-weight:500;
}
#permissionSelectMenu [data-value=auto] {--tone:light-dark(#b05a2e,#e59b6d)}
#permissionSelectMenu .select-option::before {width:15px;height:15px;color:var(--tone)}
#permissionSelectMenu .select-option span {white-space:normal;overflow-wrap:anywhere;padding-right:14px;line-height:1.3}
#permissionSelectMenu .select-option small {
  grid-column:1/-1;font-size:11px;line-height:1.42;color:var(--muted);font-weight:400;
  overflow-wrap:anywhere;
}
#permissionSelectMenu .select-option:hover:not(:disabled) {background:light-dark(rgb(28 25 23 / 4.2%),rgb(255 248 238 / 6.5%))}
#permissionSelectMenu .select-option[aria-selected=true] {
  background:light-dark(color-mix(in srgb,var(--tone) 7.5%,transparent),color-mix(in srgb,var(--tone) 14%,transparent));
  box-shadow:inset 0 0 0 .5px color-mix(in srgb,var(--tone) 20%,transparent);
  color:var(--tone);
}
#permissionSelectMenu .select-option[aria-selected=true]::after {top:15px;right:10px;color:currentColor}
:root:not([data-input-mode="pointer"]) #permissionSelectMenu .select-option:focus-visible {
  outline:2px solid var(--tone);outline-offset:-2px;
}
@media(max-width:350px) {
  #permissionSelectMenu .select-option {padding-inline:8px;column-gap:4px}
}
#composer {container-type:inline-size}
#composer .composer-toolbar {flex-wrap:wrap;align-items:center}
#composer .composer-tools,#composer .composer-actions {flex:none;flex-wrap:nowrap}
#composer .composer-models {flex:1 1 100px;min-width:0}
#composer #effortSelectTrigger {justify-content:center;gap:3px;min-width:28px;padding-inline:6px}
#composer #effortSelectTrigger .ui-icon {color:inherit;width:18px;height:18px;flex:none;display:block;stroke:currentColor;stroke-width:1.65;stroke-linejoin:round;stroke-linecap:round}
#composer #effortSelectTrigger[data-value=auto] .select-value {position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
#composer #effortSelectTrigger[data-value=auto] {color:var(--accent)}
#composer #effortSelectTrigger:not([data-value=auto]) {color:var(--accent-strong)}
.topbar-actions #permissionSelectTrigger[data-value=normal] .access-icon {color:var(--accent-strong)}
/* Keep room for the model and effort controls even when both queue actions appear. */
@container (max-width:430px) {
 #composer .composer-toolbar:has(.queue-button:not([hidden])) .composer-actions {flex-basis:100%;justify-content:flex-end}
}
@container (max-width:530px) {
 #composer .composer-toolbar {gap:4px}
 #composer #effortSelectTrigger .select-value {position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
 #composer .composer-tools .composer-chip > span:not(.context-chip-count){display:none}
 #composer .composer-tools,#composer .composer-models {gap:3px}
 #composer .composer-tools .composer-chip {padding-inline:5px}
}
@container(max-width:390px){
 #modelSelectTrigger {padding-inline:5px}
}
@media(max-width:560px), (pointer:coarse){
 #composer #effortSelectTrigger,.topbar-actions #permissionSelectTrigger,#composer :is(#modelSelectTrigger,.composer-tools .composer-chip) {min-height:40px;min-width:40px}
 #composer :is(#modelSelectTrigger,#effortSelectTrigger,.composer-chip) .ui-icon {width:16px;height:16px}
 #composer :is(.send-button,.stop-button)::before {content:"";position:absolute;inset:-5px}
 #composer :is(.send-button,.stop-button) {position:relative}
 :is(#permissionSelectMenu,#effortSelectMenu) .select-option {min-height:40px}
}
@media(max-width:705px){
 #mp-brands {height:146px;max-height:146px;align-content:safe end;padding:8px 6px;margin:-8px -6px}
 #mp-brands:has(>.brand:nth-child(2):last-child){grid-template-columns:repeat(2,minmax(0,1fr))}
 #mp-brands .brand:only-child {grid-column:1/-1;justify-self:center;width:min(180px,60%)}
 #modelPicker .brand-name {max-width:95%}
}
@media(max-width:705px) and (max-height:440px){
 #mp-brands {height:77px;max-height:77px}
 #mp-deck {--visible:clamp(130px,calc(100dvh - 116px),324px)}
}
@media(forced-colors:active){
 #modelPicker .brand[aria-pressed=true],#modelPicker .tile[aria-current=true] {outline:1px solid Highlight}
}
`;
