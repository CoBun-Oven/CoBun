/** Custom endpoint model management, shared by Chat and Task. */
export const WEB_UI_PROVIDER_MODEL_STYLES = String.raw`
#providerEditor:has(#providerAuthName:required) {
  width: min(380px, calc(100vw - 24px));
  border: 0;
  border-radius: 21px;
}
#providerEditor:has(#providerAuthName:required) .auth-heading {
  grid-template-columns: 52px minmax(0,1fr) 52px;
  min-height: 35px;
}
#providerEditorTitle { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#providerEditor:has(#providerAuthName:required) .auth-field {
  border: none;
  border-radius: 10px;
  padding-inline: 10px;
  background: color-mix(in srgb, var(--surface-subtle) 66%, transparent);
}
#providerAuthAdvanced {
  --id-row: 42px;
  --id-focus: linear-gradient(110deg, var(--accent-soft), var(--surface-subtle));
  height: clamp(238px, calc(100dvh - 200px), 298px);
  align-self: stretch;
}
#providerAuthAdvanced [hidden], #providerAuthPage[aria-expanded="true"],
#providerAuthBack:has(+ #providerModelsBack:not([hidden])) { display: none; }
#providerEditor #providerModelsBack {
  justify-self: start;
  display: inline-flex;
  gap: 1px;
  padding: 0 5px 0 0;
  margin-inline: -5px 0;
  height: 30px;
  color: var(--muted);
  align-items: center;
  font-size: 12px;
  white-space: nowrap;
  border: none;
  border-radius: 8px;
  background: transparent;
}
#providerEditor #providerModelsBack[hidden] { display: none; }
#providerAuthModelField, #providerCatalogPage {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
#providerAuthAdvanced button {
  display: flex;
  align-items: center;
  border: none;
  background: transparent;
  color: inherit;
  padding: 0;
  border-radius: 9px;
  font-size: 13px;
}
#providerAuthAdvanced .ui-icon, #providerModelsBack .ui-icon {
  width: 16px; height: 16px; flex: none;
}
.model-discovery {
  position: relative; isolation: isolate; overflow: hidden;
  display: flex; flex: none; align-items: center; gap: 12px;
  height: 74px; border-radius: 15px; padding-inline: 15px;
  background: linear-gradient(108deg, color-mix(in srgb,var(--surface-subtle) 65%,var(--surface-raised)), var(--accent-soft));
}
.model-discovery > svg {
  position: absolute; right: 0; top: 0; height: 100%; z-index: -1;
  color: var(--accent); opacity: .24; pointer-events: none;
  -webkit-mask-image: linear-gradient(100deg, transparent, black 84%);
  mask-image: linear-gradient(100deg, transparent, black 84%);
}
.model-discovery:not(:has(:checked)) { background: var(--surface-subtle); }
.model-discovery:not(:has(:checked)) > svg, #providerCatalog:disabled small svg { display:none; }
#providerCatalog { flex: 1; flex-direction: column; justify-content: center; gap: 4px; height: 100%; }
#providerAuthAdvanced #providerCatalog { align-items: flex-start; opacity: 1; }
#providerCatalog strong { font-size: 14px; font-weight: 560; color: var(--ink-strong); }
#providerCatalog small { display:flex; align-items:center; gap: 3px; color:var(--accent); font-size:12px; }
#providerCatalog:disabled small { color:var(--muted); }
#providerCatalog:hover:enabled small { color:var(--accent-strong); }
.model-discovery .switch { cursor: pointer; }
.model-discovery .switch::before { content:""; position:absolute; inset:-11px -6px; }
.model-list-heading, .model-catalog-tools {
  display:flex; align-items:center; gap:7px; font-size:12px; color:var(--muted);
  font-weight:500; font-variant-numeric:tabular-nums; margin:15px 3px 5px; min-height:22px;
}
.provider-model-scroll {
  overflow:auto; min-height:0; scrollbar-width:none; overscroll-behavior:contain;
  padding:2px; margin:0 -2px;
}
.provider-model-scroll::-webkit-scrollbar, #providerAuthModel::-webkit-scrollbar { display:none; }
.model-id-row,.model-id-entry {
  display:flex; align-items:center; gap:11px; height:var(--id-row); flex:none;
  padding:0 5px 0 8px; border-radius:10px;
}
#providerAuthAdvanced .model-id-name, #providerAuthModel, #providerAuthAdvanced #providerCatalogResults button {
  font:500 13px/20px var(--font-mono); color:var(--ink-strong); text-align:start;
}
#providerAuthAdvanced .model-id-name {
  display:block; flex:1; min-width:0; height:100%; text-overflow:ellipsis;
  white-space:nowrap; overflow:hidden; user-select:none; cursor:default;
}
#providerEditor #providerModelsBack:hover, .model-id-row:hover, .model-id-row:focus-within,
#providerAuthAdvanced #providerModelAdd:hover, #providerAuthAdvanced #providerCatalogResults button:hover {
  background:color-mix(in srgb, var(--surface-hover) 55%, transparent);
}
#providerAuthAdvanced .model-id-remove, #providerAuthAdvanced .model-id-entry button {
  height:30px; width:28px; flex:none; justify-content:center; color:var(--muted);
}
#providerAuthAdvanced .model-id-remove:hover { color:var(--danger); background:var(--danger-soft); }
@media (hover:hover) and (pointer:fine) {
  .model-id-row:not(:hover,:focus-within) .model-id-remove { opacity:0; }
}
#providerAuthAdvanced .model-id-entry button { color:var(--accent); }
.model-id-entry { background:var(--surface-subtle); }
.model-id-entry:focus-within, #providerEditor:has(#providerAuthName:required) .auth-field:focus-within,
.model-catalog-search:focus-within { background:var(--id-focus, var(--accent-soft)); }
#providerAuthModel,#providerAuthAdvanced .model-catalog-search input {
  flex:1; padding:8px 0; resize:none; min-width:0; height:36px; width:100%; margin:0;
  border:none; outline:none; box-shadow:none; background:transparent; cursor:text;
  caret-color:var(--accent); scrollbar-width:none;
}
#providerAuthAdvanced #providerModelAdd {
  flex:none; margin-top:5px; gap:11px; min-height:36px; padding-left:10px;
  justify-content:flex-start; color:var(--accent);
}
.model-motif { position:relative; flex:0 0 18px; height:18px; pointer-events:none; }
.model-motif span { position:absolute; border:1px solid currentColor; border-radius:50%; }
.model-motif[data-pattern="0"] { color:color-mix(in srgb,#728ab1 82%,var(--ink)); }
.model-motif[data-pattern="0"] span { inset:0 5px; transform:rotate(calc(60deg * var(--n) + 20deg)); }
.model-motif[data-pattern="2"] {
  color:color-mix(in srgb,#ba834e 86%,var(--ink));
  -webkit-mask-image:radial-gradient(circle,transparent 24%,black 27%,black 33%,transparent 36%,transparent 45%,black 48%);
  mask-image:radial-gradient(circle,transparent 24%,black 27%,black 33%,transparent 36%,transparent 45%,black 48%);
  background:radial-gradient(circle,currentColor 39%,transparent 41%);
}
.model-motif[data-pattern="2"] span {
  inset:0 8.5px; transform:rotate(calc(22.5deg * var(--n))); background:currentColor; border:0; border-radius:2px;
}
.model-motif[data-pattern="1"] { color:color-mix(in srgb,#448c85 82%,var(--ink)); }
.model-motif[data-pattern="1"] span {
  inset:calc(.4px + var(--n) * 2.45px); border-radius:38%; transform:rotate(calc(28deg - var(--n) * 16deg));
}
.model-catalog-tools { margin:0 0 10px; min-height:36px; justify-content:space-between; }
.model-catalog-search {
  display:flex; align-items:center; border-radius:20px; width:33px;
  background:var(--surface-subtle); height:33px; overflow:hidden;
}
.model-catalog-search:has([aria-expanded="true"]) { width:min(60%,190px); }
#providerAuthAdvanced .model-catalog-search button { width:33px; height:33px; justify-content:center; flex:none; }
#providerAuthAdvanced .model-catalog-search input { color:var(--ink); font-size:13px; padding-right:6px; }
#providerAuthAdvanced #providerCatalogResults button {
  width:100%; white-space:normal; min-height:39px; gap:10px; padding:7px 8px;
  justify-content:space-between; overflow-wrap:anywhere; font-size:12.5px;
}
#providerCatalogResults button::after { content:"✓"; color:var(--accent); }
#providerAuthAdvanced #providerCatalogResults [aria-pressed="false"] { color:var(--muted); }
#providerCatalogResults button[aria-pressed="false"]::after { content:"–"; color:var(--muted); }
@media (prefers-reduced-motion:no-preference) {
  .model-catalog-search { transition:width 220ms ease; }
  .model-id-row,.model-id-remove { transition:background 160ms,opacity 160ms; }
}
@media (max-width:370px) {
  #providerEditor form {padding-inline:14px;}
  #providerEditor:has(#providerAuthName:required) .auth-heading { grid-template-columns:44px minmax(0,1fr) 44px; }
  #providerEditorTitle {font-size:14px;}
}
@media (pointer:coarse) {
  #providerAuthAdvanced { --id-row:44px; }
  #providerAuthAdvanced .model-id-remove, #providerAuthAdvanced .model-id-entry button { width:40px; height:40px; }
}
/* Compact settings lists share the account picker palette, including on dark surfaces. */
.settings-select-control .settings-select.select-trigger {
  background:color-mix(in srgb,var(--surface-subtle) 52%,transparent);
  border-color:color-mix(in srgb,var(--border) 72%,transparent);
  border-radius:9px;
}
.settings-select-control.is-open .settings-select,
.settings-select-control .settings-select:enabled:hover {
  background:var(--surface-subtle);
  border-color:var(--border-strong);
}
.settings-capabilities .settings-select-control {width:100%;flex:auto}
.select-menu.settings-menu {
  min-width:0; max-width:calc(100vw - 20px); gap:0; padding:4px;
  grid-template-columns:minmax(0,1fr); grid-auto-rows:max-content;
  overscroll-behavior:contain; animation:none;
  border:1px solid var(--border);
  border-radius:12px;
  background:var(--surface-raised);
  box-shadow:0 6px 22px rgb(0 0 0 / 10%),0 1px 3px rgb(0 0 0 / 6%);
}
@supports ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))) {
  :root .select-menu.settings-menu {
    background:linear-gradient(150deg,
      color-mix(in srgb,var(--surface-raised) 97%,transparent),
      color-mix(in srgb,var(--surface-raised) 94%,transparent));
    box-shadow:0 7px 22px rgb(0 0 0 / 12%),inset 0 1px rgb(255 255 255 / 12%);
    -webkit-backdrop-filter:blur(22px) saturate(135%);
    backdrop-filter:blur(22px) saturate(135%);
  }
}
@media (prefers-reduced-transparency:reduce) {
  :root .select-menu.settings-menu { background:var(--surface-raised); backdrop-filter:none; -webkit-backdrop-filter:none; }
}
.settings-menu .select-group {
  margin:2px 3px 0; border-top:1px solid var(--border); padding-top:1px;
}
.settings-menu .select-heading {
  color:var(--muted); font-size:10.5px; font-weight:550; line-height:1.25;
  padding:3px 6px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis;
}
.settings-menu .select-option {
  min-height:22px; padding:2px 24px 2px 9px; font-size:12px; border-radius:6px;
}
.settings-menu .select-group .select-option {padding-left:6px}
.settings-menu .select-option[aria-selected="true"] {
  background:transparent; color:var(--accent-strong); font-weight:600;
}
.settings-menu .select-option:enabled:is(:hover,:focus-visible) {
  background:color-mix(in srgb,var(--accent) 11%,transparent);
}
.settings-menu .select-option[aria-selected="true"]::after {color:var(--accent)}
@media (pointer:coarse) {
  .settings-menu .select-option { min-height:40px; }
}
`;
