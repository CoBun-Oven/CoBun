/** Searchable command palette and keyboard-first action navigation. */
export const WEB_UI_PALETTE_STYLES = String.raw`
.command-trigger {
  height: 34px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 9px;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-raised) 64%, transparent);
  border: 1px solid var(--border);
  border-radius: 9px;
}

.command-trigger:hover {
  color: var(--ink-strong);
  border-color: var(--border-strong);
  background: var(--surface-raised);
}

.command-trigger .ui-icon {
  width: 14px;
  height: 14px;
}

.command-trigger kbd {
  padding: 2px 5px;
  color: var(--faint);
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 5px;
  font: 11px/1.3 var(--font-mono);
}

.command-palette {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  place-items: start center;
  padding: max(72px, 11vh) 20px 20px;
}

.command-palette[hidden] {
  display: none;
}

.command-palette-backdrop {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: radial-gradient(
    ellipse 88% 76% at 50% 44%,
    light-dark(rgb(218 214 206 / 20%), rgb(14 13 12 / 34%)),
    light-dark(rgb(198 194 186 / 32%), rgb(8 7 6 / 52%))
  );
  -webkit-backdrop-filter: blur(12px) saturate(1.22);
  backdrop-filter: blur(12px) saturate(1.22);
  cursor: default;
}

.command-palette-dialog {
  position: relative;
  min-width: 0;
  width: min(540px, 100%);
  max-height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--ink);
  animation: modal-sheet-in 160ms var(--ui-ease-spring) both;
}

.command-search {
  flex: 0 0 auto;
  min-height: 50px;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 0 10px 0 16px;
  background: transparent;
  color: var(--muted);
  border-bottom: 1px solid light-dark(rgb(0 0 0 / 6%), rgb(255 255 255 / 8%));
}

.command-search-lens {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
}
.command-search-lens .ui-icon { width: 18px; height: 18px; color: var(--muted); }
.command-search .icon-button {
  width: var(--ui-h-sm);
  height: var(--ui-h-sm);
  border: 0;
  border-radius: 999px;
  background: transparent;
}
.command-search .icon-button:hover { background: var(--surface-hover); }

.command-search input {
  width: 100%;
  height: 44px;
  min-height: 0;
  padding: 0;
  color: var(--ink-strong);
  background: transparent;
  border: 0;
  outline: 0;
  box-shadow: none;
  font-size: 15px;
}

.command-search input::placeholder {
  color: var(--muted);
}

.command-results {
  --result-height: 48px;
  --result-gap: 2px;
  --result-limit: min(364px, 58vh);
  min-height: 0;
  flex: 0 1 auto;
  max-height: var(--result-limit);
  display: grid;
  gap: var(--result-gap);
  overflow-y: auto;
  padding: 8px;
  scroll-padding-block: 6px;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--border-strong) transparent;
}

/* Keep complete rows between the search field and footer at short window heights. */
@supports (height: round(down, 10px, 2px)) {
  .command-palette:not(.is-navigation) .command-results {
    --row-step: calc(var(--result-height) + var(--result-gap));
    --inset: calc(16px - var(--result-gap));
    max-height: calc(round(down, var(--result-limit) - var(--inset), var(--row-step)) + var(--inset));
  }
}

.command-results::-webkit-scrollbar {
  width: 6px;
}

.command-results::-webkit-scrollbar-thumb {
  background: var(--border-strong);
  border-radius: 999px;
}

.command-result {
  min-width: 0;
  min-height: var(--result-height);
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  color: var(--ink);
  background: transparent;
  border: 0;
  border-radius: 10px;
  text-align: left;
  transition: background-color 110ms ease, color 110ms ease, transform 110ms var(--ui-ease-spring);
}

.command-result:active:not(:disabled) {
  transform: scale(0.992);
}

.command-result[aria-selected="true"] {
  color: var(--ink-strong);
  background: light-dark(rgb(28 25 23 / 4.8%), rgb(255 248 238 / 7.5%));
}

.command-result-icon {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  color: var(--muted);
  background: light-dark(rgb(0 0 0 / 3.8%), rgb(255 255 255 / 5.5%));
  border: 1px solid transparent;
  border-radius: 8px;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.navigation-results-group { display: grid; gap: 1px; }
.navigation-results-heading {
  padding: 10px 11px 5px; color: var(--muted); font: 500 12px/1.4 var(--font-sans);
}
.navigation-results-group + .navigation-results-group { border-top: 1px solid var(--border); margin-top: 4px; }
.is-navigation .command-result-icon { color: var(--ink-strong); background: transparent; border: 0; }
.command-result-icon .ui-icon { width: 17px; height: 17px; stroke-width: 1.6; }
.command-result[aria-selected="true"] .command-result-icon {
  background: light-dark(#ffffff, #34302c);
  color: var(--ink-strong);
  border-color: light-dark(rgb(0 0 0 / 8%), rgb(255 255 255 / 11%));
  box-shadow: none;
}
.is-navigation .command-result[aria-current="page"] .command-result-icon { background: var(--accent-soft); }
.command-result-copy {
  min-width: 0;
  display: grid;
  gap: 1px;
}

.command-result-copy strong,
.command-result-copy small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.command-result-copy strong {
  color: inherit;
  font: 500 13.5px/1.4 var(--font-sans);
}

.command-result-copy .message-match {
  white-space: normal;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.message-match mark {
  background: var(--accent-soft);
  color: var(--accent);
  border-radius: 3px;
}
.command-result-copy small {
  color: var(--faint);
  font: 11.5px/1.35 var(--font-sans);
  font-variant-numeric: tabular-nums;
}

.command-result-copy small.command-result-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid light-dark(rgb(28 25 23 / 11%), rgb(255 248 238 / 14%));
  background: light-dark(#faf9f6, rgb(255 248 238 / 6%));
  box-shadow: inset 0 -1px 0 light-dark(rgb(28 25 23 / 5%), rgb(0 0 0 / 28%));
  color: var(--muted);
  font: 520 11px/1 var(--font-mono);
  letter-spacing: 0.02em;
}

.command-result-copy small.command-result-cmd {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  background: light-dark(rgb(28 25 23 / 4.2%), rgb(255 248 238 / 6.5%));
  color: var(--muted);
  font: 460 11px/1 var(--font-mono);
}

.command-result[aria-selected="true"] .command-result-copy small {
  color: var(--muted);
}

.command-result[aria-selected="true"] .command-result-copy small.command-result-key {
  color: var(--ink-strong);
  background: light-dark(#ffffff, rgb(255 248 238 / 10%));
  border-color: light-dark(rgb(28 25 23 / 15%), rgb(255 248 238 / 18%));
}

.command-result[aria-selected="true"] .command-result-copy small.command-result-cmd {
  color: var(--ink-strong);
  background: light-dark(rgb(28 25 23 / 6.5%), rgb(255 248 238 / 10%));
}

/* Leave room for full paths in navigation and stack hints on small screens. */
@media (min-width: 560px) {
  .command-palette:not(.is-navigation) .command-result-copy {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
  }
  .command-palette:not(.is-navigation) .command-result-copy small {
    flex: 0 1 auto;
    max-width: 45%;
    text-align: right;
  }
}

.command-empty {
  flex: 0 0 auto;
  margin: 0;
  padding: 32px 18px;
  color: var(--faint);
  text-align: center;
}

.command-palette-footer {
  flex: 0 0 auto;
  min-height: 32px;
  display: flex;
  align-items: center;
  padding: 8px 15px;
  color: var(--faint);
  background: light-dark(rgb(28 25 23 / 2.2%), rgb(255 248 238 / 3%));
  border-top: 1px solid light-dark(rgb(28 25 23 / 5.5%), rgb(255 248 238 / 7.5%));
  font: 11px/1.4 var(--font-sans);
}

@media (pointer: coarse) {
  .command-search .icon-button { width: 40px; height: 40px; }
  .command-search input { font-size: 16px; }
}
`;
