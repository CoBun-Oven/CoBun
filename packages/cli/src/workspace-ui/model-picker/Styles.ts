/** Shared Chat and Task model chooser. */
export const WEB_UI_PICKER_STYLES = String
  .raw`#modelSelectTrigger {pointer-events:auto;display:flex;align-items:center;gap:7px;max-width:100%;min-width:0;border:0;background:none;box-shadow:none;color:var(--muted);font:500 12px var(--font-sans);height:30px;padding:0 10px 0 8px;border-radius:9px;cursor:pointer;white-space:nowrap}
#modelSelectTrigger:hover, #modelSelectTrigger[aria-expanded=true] {background:var(--surface-subtle);color:var(--ink)}
#modelSelectTrigger span {overflow:hidden;text-overflow:ellipsis}
#modelSelectTrigger img {flex:none;width:15px;height:15px;object-fit:contain}

#modelPicker {position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:none;background:none;color:var(--ink);overflow:auto;overscroll-behavior:contain;user-select:none;outline:none;
--glass:rgba(255,253,250,.76);
--shine:linear-gradient(142deg,rgba(255,255,255,.82),rgba(255,255,255,.16) 46%,rgba(255,255,255,.36) 93%);
--glint:inset 0 0 0 .5px rgba(28,22,16,.08),inset 0 2px 3px -1px #fffe,inset 1px 5px 12px -7px #fff,inset -2px -5px 12px -6px #fbf7f1a3;
--lift:0 2px 6px -2px #43352720,0 12px 26px -10px #503c2a28,0 20px 46px -20px #4f3d291a;
--tint-mix:36%;--number-base:#2d2119;
--frost:blur(18px) saturate(1.4);
--mist:rgb(191 179 160 / .23);
--beam:linear-gradient(115deg,transparent 20%,#fff6 45%,#fff0 66%);
--row:104px;--gap:17px;--ball:38px;--visible:calc(var(--row)*3 + var(--gap)*2 + 64px);scrollbar-width:none;
--ease:cubic-bezier(.2,.78,.18,1)}
#modelPicker::backdrop {background:none}
#mp-veil {position:fixed;inset:0;background:var(--mist);pointer-events:none}
.app-window {transition:filter 200ms ease}
body:has(#modelPicker[open]:not(.leaving)) .app-window {filter:blur(8px)}
#modelSelectTrigger:focus {outline:none}
:root[data-input-mode="keyboard"] #modelSelectTrigger:focus {
 outline:2px solid var(--muted);outline-offset:-2px;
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
#modelPicker #mp-media button[aria-pressed=true] {background:var(--shine),color-mix(in srgb,var(--accent) 16%,var(--glass));color:var(--accent-strong)}
#modelPicker #mp-media button[aria-pressed=true] svg{stroke-width:2.15}
#modelPicker #mp-media button.pinned::after {content:"";position:absolute;right:1px;top:2px;width:6px;height:6px;border-radius:50%;background:var(--accent)}
#modelPicker #mp-media button:focus-visible {outline:2px solid var(--accent);outline-offset:2px}
@media(hover:hover){#modelPicker #mp-media button:hover{color:var(--accent-strong)}}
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
@property --wash {syntax:"<percentage>";inherits:false;initial-value:0%}
#modelPicker .brand {
 --wash:0%;
 transition-property:transform,box-shadow,background-color,--wash,translate;
 transition-duration:.29s,.24s,.24s,.26s;
 background:var(--shine),linear-gradient(118deg,transparent,color-mix(in srgb,var(--tone) var(--wash),transparent) 88%),var(--glass);
 display:flex;align-items:center;position:relative;white-space:nowrap;gap:11px;padding-inline:15px;
 height:51px;border-radius:18px;font-size:13.5px;letter-spacing:-.18px;font-weight:530;
 transform:translateX(var(--bend));color:var(--ink-strong)
}
#modelPicker .brand img {width:21px;height:21px;object-fit:contain;flex:none}
#modelPicker .brand img[data-mark=openai] {transform:scale(1.7)}
#modelPicker .brand img[data-mark=huggingface] {transform:scale(1.2)}
#modelPicker .brand small {font-variant-numeric:tabular-nums;margin-left:auto;font-size:11.5px;letter-spacing:0;font-weight:460;color:var(--muted)}
#mp-brands [data-brand="deepseek"] {--tone:#537dff}
#mp-brands [data-brand="openrouter"] {--tone:#ea9838}
#mp-brands [data-brand="vertex"] {--tone:#9381dc}
#mp-brands [data-brand="huggingface"] {--tone:#eab719}
#mp-brands [data-brand="openai"] {--tone:#7993a3}
#mp-brands [data-brand="hearth"] {--tone:#dc7353}
#modelPicker .brand:hover {transform:translateX(calc(var(--bend) + 4px));background-color:color-mix(in srgb,var(--glass),var(--surface-raised) 25%)}
#modelPicker .brand[aria-pressed=true] {
 transform:translateX(calc(var(--bend) + 9px));
 --wash:var(--tint-mix);
 font-weight:625;box-shadow:var(--glint),var(--lift),0 9px 22px -12px color-mix(in srgb,var(--tone) 20%,transparent)
}
#modelPicker .brand[aria-pressed=true] small {color:color-mix(in srgb,var(--tone) 38%,var(--number-base));font-weight:555}
#modelPicker .brand[aria-pressed=true]::before {opacity:1;scale:1}
#modelPicker .brand::before {
 opacity:0;scale:.4;transition:opacity .18s,scale .22s var(--ease);
 content:'';position:absolute;right:42px;top:calc(50% - 3px);width:6px;height:6px;border-radius:50%;
 background:radial-gradient(circle at 32% 22%,color-mix(in srgb,var(--tone),white),var(--tone) 40%,color-mix(in srgb,var(--tone) 60%,black));
 box-shadow:0 1px 3px #35291324,0 0 8px color-mix(in srgb,var(--tone) 45%,transparent)
}
#mp-deck {position:relative;min-width:0}
#modelPicker #mp-finder {
 position:absolute;z-index:5;top:calc(5px - var(--ball));right:3px;pointer-events:auto;cursor:text;
 display:flex;align-items:center;justify-content:flex-end;overflow:hidden;
 height:var(--ball);width:var(--ball);border-radius:30px;color:var(--ink);border:0;
 box-shadow:var(--glint),var(--lift);
 transition:width 310ms cubic-bezier(.2,.82,.16,1),box-shadow .2s
}
#modelPicker #mp-finder.expanded {width:min(296px,100%)}
#modelPicker #mp-finder:focus-within {box-shadow:var(--glint),var(--lift),0 4px 16px -7px #9c7b5638}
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
#modelPicker .tile[aria-current=true] {--tint:18%;box-shadow:var(--glint),var(--lift),0 6px 18px -14px var(--dye)}
#modelPicker .tile > * {pointer-events:none}
#modelPicker .tile small {
 display:flex;gap:7px;align-items:center;font-size:11.5px;font-weight:520;letter-spacing:.08px;color:var(--muted);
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
 #modelPicker #mp-cards .tile {transition:scale .21s var(--ease),box-shadow .21s var(--ease)}
 #modelPicker #mp-cards .tile:hover {z-index:2;scale:1.022;box-shadow:var(--glint),0 4px 8px -3px #311b0f13,0 16px 28px -12px #4326102e}
 #modelPicker #mp-cards .tile:active {scale:1;box-shadow:var(--glint),var(--lift);transition-duration:70ms}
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
  --glass:#393835c2;--tint-mix:30%;--number-base:#fff6ed;--mist:#0908062e;
  --shine:linear-gradient(141deg,#fffcf721,#fff8f005 54%,#fff8ee0c);
  --glint:inset 0 0 0 .5px rgba(255,248,238,.14),inset 0 2px 3px -1px #fff6ef31,inset 1px 6px 10px -7px #fff3df27,inset -1px -3px 6px -4px #fff1e117;
  --lift:0 2px 5px -2px #100c0930,0 14px 32px -11px #0006;
  --beam:linear-gradient(115deg,transparent 20%,#fffaea39 45%,transparent 66%)
 }
 :root:not([data-theme="light"]) #modelPicker .brand img.mono,:root:not([data-theme="light"]) #modelSelectTrigger img.mono{filter:invert(1)}
 :root:not([data-theme="light"]) #modelPicker .tile::before{filter:brightness(1.4)}
 :root:not([data-theme="light"]) #modelPicker .brand small,:root:not([data-theme="light"]) #modelPicker .tile small{color:#d6cfc6}
}

 :root[data-theme="dark"] #modelPicker {
  --glass:#393835c2;--tint-mix:30%;--number-base:#fff6ed;--mist:#0908062e;
  --shine:linear-gradient(141deg,#fffcf721,#fff8f005 54%,#fff8ee0c);
  --glint:inset 0 0 0 .5px rgba(255,248,238,.14),inset 0 2px 3px -1px #fff6ef31,inset 1px 6px 10px -7px #fff3df27,inset -1px -3px 6px -4px #fff1e117;
  --lift:0 2px 5px -2px #100c0930,0 14px 32px -11px #0006;
  --beam:linear-gradient(115deg,transparent 20%,#fffaea39 45%,transparent 66%)
 }
 :root[data-theme="dark"] #modelPicker .brand img.mono,:root[data-theme="dark"] #modelSelectTrigger img.mono{filter:invert(1)}
 :root[data-theme="dark"] #modelPicker .tile::before{filter:brightness(1.4)}
 :root[data-theme="dark"] #modelPicker .brand small,:root[data-theme="dark"] #modelPicker .tile small{color:#d6cfc6}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))) {
 #modelPicker {--glass:color-mix(in srgb,var(--surface-raised) 86%,transparent)}
}
@media(prefers-reduced-transparency:reduce) {
 #modelPicker {--glass:var(--surface-raised);--frost:none;--tint-mix:24%}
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
 #mp-space {width:min(466px,calc(100% - 32px));grid-template-columns:100%;gap:11px;margin:max(12px,calc(50dvh - 274px)) auto 0}
 #mp-brands {grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:0}
 #modelPicker #mp-brands .brand {height:61px;transform:none;flex-direction:column;justify-content:center;gap:4px;padding:0;font-size:11.5px;letter-spacing:-.2px;border-radius:15px}
 #modelPicker .brand img {width:19px;height:19px}
 #modelPicker .brand small {display:none}
 #modelPicker .brand[aria-pressed=true]::before {right:11px;top:11px}
 #mp-deck {margin-right:50px;padding-top:40px;--visible:clamp(166px,calc(100dvh - 194px),358px)}
 #mp-media {left:calc(100% + 12px);top:calc(50% + 10px);gap:16px}
 #modelPicker #mp-media button:before {content:"";position:absolute;inset:-3px}
 #modelPicker #mp-finder {right:0;top:3px}
 #mp-stream {margin-inline:-14px;padding:13px 14px 31px;scroll-padding-block:24px 36px}
 #mp-cards {column-gap:12px}
 #mp-cards.few {align-content:safe center}
 #modelPicker .tile {height:var(--row);gap:7px;transform:none;border-radius:16px;padding-inline:12px}
 #modelPicker .tile small {font-size:10.5px;gap:4px;max-width:100%}
 #modelPicker .tile[aria-current] small {max-width:calc(100% - 18px)}
 #modelPicker .tile strong,#modelPicker .tile.wide strong {font-size:14px}
 #modelPicker .tile.long strong {font-size:12px}
 #modelPicker .tile::before {background-size:auto 74%;opacity:.38;-webkit-mask-image:linear-gradient(129deg,transparent 47%,#0002 65%,#000 90%);mask-image:linear-gradient(129deg,transparent 47%,#0002 65%,#000 90%)}
 #modelPicker .tile .tick {right:9px;top:9px;width:15px;height:15px}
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
@media(prefers-reduced-motion:reduce) {#modelPicker *, .app-window {transition:none!important;animation:none!important}}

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
#mp-brands::-webkit-scrollbar {display:none}
#modelPicker .brand {width:100%;min-width:0}
#modelPicker .brand .mark-fallback,#modelSelectTrigger .mark-fallback {flex:none;display:grid;place-items:center;border-radius:6px;width:19px;height:19px;background:var(--surface-subtle);font-size:11px;font-weight:650}
#modelSelectTrigger .mark-fallback {width:16px;height:16px}
#modelSelectTrigger {flex:0 1 auto;margin:0;min-width:0;max-width:min(310px,100%);overflow:hidden}
#modelSelectTrigger:disabled {opacity:.6;cursor:default}
#composer .composer-models {min-width:0;gap:3px;flex-wrap:nowrap;align-items:center;justify-content:flex-end}
#composer .effort-control {flex:none}
#composer .effort-control[hidden],body[data-mode=chat] .topbar-actions .access-control {display:none!important}
.topbar-actions #permissionSelectTrigger,#composer #effortSelectTrigger {display:inline-flex;gap:5px;align-items:center;padding:0 7px;height:29px;min-height:0;border:none;box-shadow:none;border-radius:9px;font-size:12px;color:var(--muted);background:none;white-space:nowrap}
.topbar-actions #permissionSelectTrigger {position:relative;isolation:isolate;background:transparent}
.topbar-actions #permissionSelectTrigger.danger-mode {color:var(--danger,#c64d3c)}
.topbar-actions #permissionSelectTrigger::before {content:"";position:absolute;inset:50% 0 auto;height:23px;transform:translateY(-50%);border-radius:7px;z-index:-1;pointer-events:none}
@media (hover:hover) {
 .topbar-actions #permissionSelectTrigger:hover::before {background:color-mix(in srgb,currentColor 8%,transparent)}
}
.topbar-actions #permissionSelectTrigger:active::before {background:color-mix(in srgb,currentColor 12%,transparent)}
#composer #effortSelectTrigger:is(:hover,[aria-expanded=true]) {background-color:var(--surface-subtle)}
#permissionSelectMenu,#effortSelectMenu {min-width:142px;padding:5px;border-radius:14px;background:var(--surface-raised);box-shadow:0 2px 6px #28180909,0 10px 30px #28180915}
:is(#permissionSelectMenu,#effortSelectMenu) .select-option {min-height:32px;border-radius:9px;gap:9px}
.topbar-actions .access-icon,#permissionSelectMenu .select-option::before {width:15px;height:15px}
.topbar-actions .access-icon, .full-access-copy .full-access-mark, #permissionSelectMenu .select-option::before {content:"";flex:none;background:currentColor;mask:var(--access-symbol) center/contain no-repeat;-webkit-mask:var(--access-symbol) center/contain no-repeat}
:is(#permissionSelectMenu [data-value],#permissionSelectTrigger,.full-access-mark)[data-value="strict"] {--access-symbol:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 15v2'/%3E%3C/svg%3E")}
:is(#permissionSelectMenu [data-value],#permissionSelectTrigger,.full-access-mark)[data-value="normal"] {--access-symbol:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 3l8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6Z M8.5 12l2.5 2.5 4.5-5'/%3E%3C/svg%3E")}
:is(#permissionSelectMenu [data-value],#permissionSelectTrigger,.full-access-mark)[data-value="auto"] {--access-symbol:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0M12 15v2'/%3E%3C/svg%3E")}
:is(#permissionSelectMenu [data-value],#permissionSelectTrigger,.full-access-mark)[data-value="plan"] {--access-symbol:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M8 4H5v17h14V4h-3M9 2h6v5H9zM9 11h6m-6 5h4'/%3E%3C/svg%3E")}

#permissionSelectMenu [data-value=auto] {color:var(--danger,#c64d3c)}
#composer {container-type:inline-size}
@container(max-width:465px){
 #composer .composer-tools .composer-chip > span:not(.context-chip-count){display:none}
 #composer .composer-tools {gap:3px}
 #composer .composer-tools .composer-chip {padding-inline:5px}
}
@container(max-width:390px){
 #modelSelectTrigger {padding-inline:5px}
}
@media(max-width:560px){
 .topbar-actions #permissionSelectTrigger,#composer :is(#effortSelectTrigger,#modelSelectTrigger,.composer-tools .composer-chip) {min-height:40px;min-width:40px}
}
@media(max-width:900px){
 @container composer-toolbar (max-width:660px){
  body:not([data-mode=chat]) #composer .composer-models {justify-content:flex-start;gap:6px}
  body:not([data-mode=chat]) #composer .composer-models .effort-control {margin-left:auto}
 }
}
@media(max-width:705px){
 #mp-brands {height:146px;max-height:146px;padding:8px 6px;margin:-8px -6px}
 #modelPicker .brand-name {max-width:95%}
}
@media(forced-colors:active){
 #modelPicker .brand[aria-pressed=true],#modelPicker .tile[aria-current=true] {outline:1px solid Highlight}
}
`;
