/** Application shell, navigation, and workspace header styles. */
export const WEB_UI_SHELL_STYLES = String.raw`
.app-shell {
  min-width: 0;
  min-height: 0;
  height: 100vh;
  height: 100dvh;
  display: grid;
  grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 8px;
  padding: 8px 8px 8px 0;
  background:
    radial-gradient(circle at 5% 0%, color-mix(in srgb, var(--accent) 7%, transparent), transparent 32%),
    linear-gradient(145deg, color-mix(in srgb, var(--canvas-deep) 94%, white), var(--canvas-deep)),
    var(--canvas-deep);
  transition: grid-template-columns 210ms cubic-bezier(0.2, 0.75, 0.3, 1), gap 210ms ease, padding 210ms ease;
}

.sidebar {
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 12px 13px;
  overflow: hidden;
  color: var(--sidebar-ink);
  background: transparent;
  border-right: 0;
  z-index: 30;
  transition: opacity 150ms ease, transform 210ms cubic-bezier(0.2, 0.75, 0.3, 1);
}

.sidebar-backdrop {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 25;
  border: 0;
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.brand-row {
  height: 48px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 6px;
}

.cobun-mark {
  display: block;
  flex: 0 0 auto;
  color: var(--accent);
  overflow: visible;
}

.brand-mark {
  width: 34px;
  height: 34px;
  padding: 3px;
  color: var(--accent-strong);
  background: transparent;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}

.cobun-cat-head,
.cobun-cat-face {
  vector-effect: non-scaling-stroke;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.cobun-cat-head {
  fill: none;
  stroke-width: 1.9;
}

.cobun-cat-face {
  stroke-width: 1.45;
}

.cobun-cat-eye {
  fill: currentColor;
}

.cobun-cat-satellite {
  fill: var(--brand-coral);
  filter: none;
}

.brand-name {
  color: var(--sidebar-ink);
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.025em;
  white-space: nowrap;
}

.brand-version {
  margin-left: auto;
  color: var(--sidebar-muted);
  font: 11px var(--font-sans);
  font-variant-numeric: tabular-nums;
}

.sidebar-collapse-button {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  padding: 0;
  color: var(--sidebar-faint);
  background: transparent;
  border: 0;
  border-radius: 8px;
}

.sidebar-collapse-button:hover {
  color: var(--sidebar-ink);
  background: var(--sidebar-surface);
}

.sidebar-panel-icon { display: inline-flex; }
.sidebar-close-icon { display: none; }

.sidebar-collapse-button .ui-icon {
  width: 15px;
  height: 15px;
}

.new-task-button {
  min-height: 37px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  color: var(--sidebar-ink);
  background: var(--sidebar-surface);
  border: 1px solid var(--sidebar-border);
  border-radius: 8px;
  font: 600 13px var(--font-sans);
  text-align: left;
}
.new-task-button:hover { background: var(--sidebar-active); }
.new-task-button kbd {
  margin-left: auto;
  color: var(--sidebar-muted);
  font: 11px var(--font-sans);
}
.new-task-icon { display: grid; place-items: center; color: var(--accent-strong); }
.new-task-icon .ui-icon { width: 17px; height: 17px; }

.project-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10px;
  padding: 0 6px 0 9px;
  color: var(--sidebar-muted);
  font: 600 12px/1.4 var(--font-sans);
}

.project-heading > span { margin-inline-end: auto; }
.project-heading { gap: 3px; }
@media (max-width: 760px) {
  .project-heading .new-project-button { width: 36px; height: 36px; }
}

.new-project-button {
  width: 23px;
  height: 23px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  padding: 0;
  color: var(--sidebar-faint);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
}

.new-project-button:hover,
.new-project-button:focus-visible {
  color: var(--sidebar-ink);
  background: var(--sidebar-surface);
  border-color: var(--sidebar-border);
}

.new-project-button .ui-icon {
  width: 14px;
  height: 14px;
}

.primary-nav {
  min-width: 0;
  display: grid;
  gap: 4px;
  padding: 0 2px;
}

.nav-button {
  min-width: 0;
  width: 100%;
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
  color: var(--sidebar-muted);
  background: transparent;
  border: 0;
  border-radius: 10px;
  font-size: 13px;
  text-align: left;
  transition: color 140ms ease, background 140ms ease;
}

.nav-button span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-button:hover,
.nav-button.is-active {
  color: var(--sidebar-ink);
  background: var(--sidebar-active);
}

.nav-button.is-active {
  position: relative;
  font-weight: 620;
  border: 1px solid var(--sidebar-border);
  box-shadow: var(--shadow-sm);
}

.nav-button.is-active::after {
  content: "";
  position: absolute;
  left: -1px;
  width: 2px;
  height: 15px;
  background: color-mix(in srgb, var(--accent) 74%, white);
  border-radius: 0 2px 2px 0;
  box-shadow: none;
}

.project-section {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  flex: 0 1 auto;
  overflow: hidden;
}
.project-section:has(.project-toggle[aria-expanded="false"]) {
  flex: 0 0 auto;
  grid-template-rows: auto;
}
.recent-projects-shell { min-width: 0; min-height: 0; max-height: min(170px, 24dvh); display: grid; flex: 0 1 auto; }
.recent-projects-shell[hidden] { display: none; }

.project-list {
  min-width: 0;
  min-height: 0;
  display: grid;
  align-content: start;
  gap: 1px;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.registered-project {
  position: relative;
  min-width: 0;
  color: var(--sidebar-muted);
  border-radius: 7px;
}

.registered-project:hover, .registered-project:focus-within { background: var(--sidebar-surface); color: var(--sidebar-ink); }

.registered-project-open {
  width: 100%; min-height: 34px;
  display: grid; grid-template-columns: 18px minmax(0, 1fr); align-items: center; gap: 8px;
  padding: 4px 34px 4px 9px;
  color: inherit; background: transparent; border: 0; border-radius: inherit; text-align: left;
}
.registered-project-open:focus-visible { outline-offset: -2px; }

.registered-project-open.is-switching,
.recent-session[aria-busy="true"] {
  cursor: progress;
  color: var(--accent-strong);
  background: var(--accent-soft);
}
.registered-project-open.is-switching .project-folder-icon,
.recent-session[aria-busy="true"] .recent-session-meta { visibility: hidden; }
.registered-project-open.is-switching::after,
.recent-session[aria-busy="true"]::after {
  content: "";
  position: absolute;
  top: calc(50% - 6px);
  width: 12px; height: 12px;
  border: 1.5px solid currentColor;
  border-inline-end-color: transparent;
  border-radius: 50%;
}
.registered-project-open.is-switching::after { inset-inline-start: 12px; }
.recent-session[aria-busy="true"]::after { inset-inline-end: 8px; }
@media (prefers-reduced-motion: no-preference) {
  .registered-project-open.is-switching::after,
  .recent-session[aria-busy="true"]::after { animation: cobun-nav-progress .8s linear infinite; }
}
@keyframes cobun-nav-progress { to { transform: rotate(1turn); } }

.registered-project-remove {
  position: absolute;
  top: 50%;
  right: 8px;
  width: 23px;
  height: 23px;
  display: grid;
  place-items: center;
  color: var(--sidebar-faint);
  background: transparent;
  border: 0;
  border-radius: 6px;
  opacity: 0;
  transform: translateY(-50%);
  transition: opacity 120ms ease, color 120ms ease, background 120ms ease;
}

.registered-project:focus-within .registered-project-remove,
.registered-project:hover .registered-project-remove { opacity: 1; }

.registered-project-remove:focus-visible {
  outline: none;
  opacity: 1;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 48%, transparent);
}


.current-project-row:has(#archiveCurrentProject:not([hidden])) .project-toggle { padding-inline-end: 38px; }
.current-project-row .registered-project-remove { right: 4px; }
.registered-project-remove .ui-icon, .project-archive-list summary .ui-icon { width: 15px; height: 15px; }
.registered-project-remove:hover { color: var(--accent-strong); background: var(--accent-soft); }
.project-archive-list { color: var(--sidebar-muted); font-size: 12px; min-height: 0; overflow: auto; max-height: 26dvh; }
.project-archive-list summary { padding: 7px 8px; cursor: pointer; }
.project-archive-list summary .ui-icon { vertical-align: middle; margin-inline: 4px; }
#projectArchiveCount { margin-inline-start: 4px; font-variant-numeric: tabular-nums; }
.archive-restore-row { width: 100%; padding: 7px 9px; display: flex; align-items: center; gap: 8px; text-align: start; border: 0; border-radius: 6px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.archive-restore-row:hover, .archive-restore-row:focus-visible { background: var(--sidebar-active); color: var(--sidebar-ink); }
.archive-restore-row > span:first-child { min-width: 0; flex: 1; }
.archive-restore-row strong, .archive-restore-row small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.archive-restore-row > span:last-child { color: var(--accent-strong); }
.archived-workspace { grid-column: 1 / -1; grid-row: 3; place-self: center; text-align: center; padding: 20px; }
.archived-workspace > .ui-icon { width: 30px; height: 30px; color: var(--accent-strong); }
.archived-workspace h2 { margin: 12px 0 4px; font-size: 22px; }
.archived-workspace p { color: var(--muted); margin: 0 0 16px; }
.project-is-archived :is(#conversation,#workbench,#projectSection,#newTaskButton,#tasksButton,#contextMeter) { display: none !important; }
.project-archive-dialog { width: min(380px, calc(100vw - 32px)); max-height: 85dvh; overflow: auto; box-sizing: border-box; padding: 22px; border: 1px solid var(--border-strong); border-radius: 16px; background: var(--surface); color: var(--ink); box-shadow: var(--shadow-sm); }
.project-archive-dialog::backdrop { background: rgb(10 20 18 / 38%); }
.project-archive-dialog h2 { margin: 0 0 15px; font-size: 20px; }
.project-archive-dialog strong, .project-archive-dialog small { display: block; overflow-wrap: anywhere; }
.project-archive-dialog small, .project-archive-dialog p { color: var(--muted); }
.project-archive-dialog p { font-size: 14px; line-height: 1.55; }
.project-archive-dialog footer { display: flex; justify-content: flex-end; gap: 8px; }
.project-archive-dialog [value="archive"] { color: var(--surface); background: var(--accent-strong); border: 0; border-radius: 8px; padding: 6px 12px; cursor: pointer; }
.project-toggle {
  width: 100%; min-width: 0; min-height: 34px;
  display: grid; grid-template-columns: 18px minmax(0, 1fr) auto 14px; gap: 8px; align-items: center;
  padding: 4px 8px 4px 9px; color: var(--sidebar-ink);
  background: transparent; border: 0; border-radius: 7px; text-align: left;
}
.project-toggle:hover { background: var(--sidebar-surface); }
.project-toggle:focus-visible { outline-offset: -2px; }
.project-folder-icon { display: grid; place-items: center; color: var(--sidebar-muted); }
.project-toggle .project-folder-icon { color: var(--accent-strong); }
.project-folder-icon .ui-icon { width: 17px; height: 17px; }

.project-copy {
  min-width: 0;
  display: grid;
  gap: 2px;
}

.project-copy strong,
.project-copy small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-copy strong {
  font-size: 12.5px;
  font-weight: 650;
}

.project-copy small {
  color: var(--sidebar-muted);
  font: 11.5px/1.35 var(--font-mono);
}

.project-chat-count {
  color: var(--sidebar-muted);
  font: 11px var(--font-sans);
  font-variant-numeric: tabular-nums;
}

.project-toggle-chevron {
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  color: var(--sidebar-faint);
  transition: transform 150ms ease;
}

.project-toggle-chevron .ui-icon {
  width: 13px;
  height: 13px;
}

.project-toggle[aria-expanded="false"] .project-toggle-chevron {
  transform: rotate(-90deg);
}

.project-chat-body {
  min-width: 0;
  min-height: 0;
  margin-inline-start: 17px;
  padding: 0 1px 0 8px;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  border-inline-start: 1px solid var(--sidebar-border);
}

.project-chat-body,
.project-list {
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--accent) 42%, var(--sidebar-faint)) color-mix(in srgb, var(--sidebar-border) 36%, transparent);
}

.project-chat-body:focus-visible,
.project-list:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 58%, transparent);
  outline-offset: -2px;
  border-radius: 0 0 11px 11px;
}

.project-chat-body::-webkit-scrollbar,
.project-list::-webkit-scrollbar {
  width: 9px;
}

.project-chat-body::-webkit-scrollbar-track,
.project-list::-webkit-scrollbar-track {
  background: color-mix(in srgb, var(--sidebar-border) 36%, transparent);
  border-radius: 999px;
}

.project-chat-body::-webkit-scrollbar-thumb,
.project-list::-webkit-scrollbar-thumb {
  min-height: 34px;
  background: color-mix(in srgb, var(--accent) 42%, var(--sidebar-faint));
  border: 2px solid transparent;
  border-radius: 999px;
  background-clip: padding-box;
}

.project-chat-body:hover::-webkit-scrollbar-thumb,
.project-chat-body:focus-within::-webkit-scrollbar-thumb,
.project-list:hover::-webkit-scrollbar-thumb,
.project-list:focus-within::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--accent) 48%, var(--sidebar-faint));
  background-clip: padding-box;
}

.project-chat-body[hidden] {
  display: none;
}

/* Indicate when more navigation items are outside the viewport. */
.project-list.has-scroll-before,
.project-chat-body.has-scroll-before {
  box-shadow: inset 0 9px 13px -13px color-mix(in srgb, var(--accent) 76%, var(--sidebar-ink));
}

.project-list.has-scroll-after,
.project-chat-body.has-scroll-after {
  box-shadow: inset 0 -9px 13px -13px color-mix(in srgb, var(--accent) 76%, var(--sidebar-ink));
}

.project-list.has-scroll-before.has-scroll-after,
.project-chat-body.has-scroll-before.has-scroll-after {
  box-shadow:
    inset 0 9px 13px -13px color-mix(in srgb, var(--accent) 76%, var(--sidebar-ink)),
    inset 0 -9px 13px -13px color-mix(in srgb, var(--accent) 76%, var(--sidebar-ink));
}

.recent-section {
  min-height: 0;
  display: grid;
  grid-auto-rows: max-content;
  align-content: start;
  margin-top: 2px;
}

.session-search {
  min-width: 0;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 2px 3px 3px;
  padding: 0 9px;
  color: var(--sidebar-faint);
  background: color-mix(in srgb, var(--sidebar-surface) 75%, transparent);
  border: 1px solid var(--sidebar-border);
  border-radius: 8px;
}

.session-search[hidden] {
  display: none;
}

.session-search .ui-icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}

.session-search input {
  min-width: 0;
  width: 100%;
  padding: 0;
  color: var(--sidebar-ink);
  background: transparent;
  border: 0;
  outline: 0;
  font: 500 12px/1 var(--font-sans);
}

.session-search input::placeholder {
  color: var(--sidebar-faint);
}

.session-search:focus-within {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--sidebar-border));
}

.session-show-more {
  justify-self: center;
  margin: 3px 0 1px;
  padding: 4px 9px;
  color: var(--sidebar-muted);
  background: transparent;
  border: 0;
  border-radius: 7px;
  font: 600 11px/1.2 var(--font-sans);
}

.session-show-more:hover {
  color: var(--sidebar-ink);
  background: var(--sidebar-surface);
}

.session-show-more[hidden] {
  display: none;
}

.recent-section[hidden] {
  display: none;
}

.archive-toggle {
  justify-self: start;
  display: inline-flex; align-items: center; gap: 6px; min-height: 28px; padding: 2px 7px;
  color: var(--sidebar-muted); background: transparent; border: 0; border-radius: 5px;
  font: 11px var(--font-sans);
}
.archive-toggle b { font-weight: 500; font-variant-numeric: tabular-nums; }
.archive-toggle .ui-icon { width: 13px; height: 13px; }
.archive-toggle:hover, .archive-toggle[aria-expanded="true"] { color: var(--sidebar-ink); background: var(--sidebar-surface); }
.archive-toggle[hidden] { display: none; }
.recent-sessions, .archived-sessions { min-width: 0; display: grid; gap: 2px; padding: 2px 0; }
.session-row {
  min-width: 0;
  position: relative; display: flex; align-items: center;
  border-radius: 6px;
}
.session-row:hover, .session-row:focus-within { background: var(--sidebar-surface); }
.session-row.is-active { color: var(--accent-strong); background: var(--accent-soft); }
.session-row.is-active::before {
  content: ""; position: absolute; inset-inline-start: 0; width: 2px; height: 13px;
  border-radius: 2px; background: var(--accent); pointer-events: none;
}
.session-row.is-active .recent-session { color: inherit; font-weight: 620; cursor: default; }
.recent-session {
  min-width: 0; flex: 1; min-height: 33px;
  display: flex; align-items: center; gap: 6px; padding: 4px 7px 4px 10px;
  color: var(--sidebar-ink); background: transparent; border: 0; border-radius: inherit;
  text-align: left; font: 400 13px/1.35 var(--font-sans);
}
.recent-session:focus-visible { outline-offset: -2px; }
.session-actions {
  flex: 0 0 0; width: 0; overflow: hidden;
  display: flex; align-items: center; gap: 1px; opacity: 0; pointer-events: none;
}
.session-row:is(:hover, :focus-within) .session-actions { width: auto; flex-basis: auto; opacity: 1; pointer-events: auto; }
.session-row:has(.session-actions):is(:hover, :focus-within) .recent-session-meta { display: none; }

.session-action {
  width: 26px;
  height: 28px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  padding: 0;
  color: var(--sidebar-faint);
  background: transparent;
  border: 0;
  border-radius: 7px;
}

.session-action .ui-icon {
  width: 14px;
  height: 14px;
  stroke-width: 1.7;
}

.session-action:hover {
  color: var(--sidebar-ink);
  background: var(--sidebar-active);
}

.session-action.is-danger:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

.session-row.is-archived .recent-session {
  cursor: default;
  opacity: 0.72;
}

.archived-panel {
  min-height: 0;
  display: grid;
  gap: 4px;
  margin: 5px 2px 0;
  padding-top: 7px;
  border-top: 1px solid var(--sidebar-border);
}

.archived-panel[hidden] {
  display: none;
}




.session-list-empty {
  margin: 0;
  padding: 9px 11px;
  color: var(--sidebar-faint);
  font-size: 11px;
}

.session-list-empty[hidden] {
  display: none;
}

.recent-session-title,
.recent-session-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-session-title {
  flex: 1; min-width: 0;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  white-space: normal; overflow-wrap: anywhere;
}
.recent-session-meta {
  flex: none;
  color: var(--sidebar-muted);
  font: 11px/1.35 var(--font-sans);
  font-variant-numeric: tabular-nums;
}

.recent-session:disabled,
.new-task-button:disabled {
  cursor: wait;
  opacity: 0.55;
}

.ui-icon {
  width: 17px;
  height: 17px;
  flex: 0 0 auto;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.sidebar-spacer {
  min-height: 4px;
  flex: 1 0 4px;
}

.sidebar-footer { flex-shrink: 0; display: grid; gap: 2px; padding-top: 8px; border-top: 1px solid var(--sidebar-border); }
.sidebar-footer .nav-button { min-height: 36px; font-size: 12px; }
.sidebar-footer kbd { margin-left: auto; color: var(--sidebar-faint); font: 10px var(--font-sans); }
.workspace-tools { display: flex; gap: 3px; align-items: center; }
.workspace-tool { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 9px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--muted); font: 12px var(--font-sans); white-space: nowrap; }
.workspace-tool:hover { background: var(--surface-hover); color: var(--ink); }
.workspace-tool[aria-expanded="true"] { color: var(--accent-strong); background: var(--accent-soft); border-color: var(--border); }
.workspace-tool .ui-icon { width: 15px; height: 15px; }

.workspace-view {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-rows: 62px auto minmax(0, 1fr);
  overflow: hidden;
  scrollbar-gutter: auto;
  background: var(--canvas);
  border: 1px solid color-mix(in srgb, white 8%, var(--border-strong));
  border-radius: 18px;
  box-shadow: var(--shadow-sm);
}

.topbar {
  grid-row: 1;
  min-width: 0;
  height: 62px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 0 clamp(18px, 2vw, 30px);
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--surface-glass) 97%, white);
  box-shadow: 0 1px 0 color-mix(in srgb, var(--surface-raised) 68%, transparent);
  backdrop-filter: blur(24px) saturate(125%);
  z-index: 15;
}

.topbar-start,
.topbar-actions {
  min-width: 0;
  display: flex;
  align-items: center;
}

.topbar-start {
  flex: 1 1 0;
  gap: 10px;
}

.topbar-actions {
  flex: 0 0 auto;
  gap: 8px;
}

.context-meter {
  --context-pct: 0%;
  height: 34px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 9px;
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 9px;
}

.context-meter:hover {
  color: var(--ink-strong);
  background: color-mix(in srgb, var(--surface-raised) 64%, transparent);
  border-color: var(--border);
}

.context-ring {
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  background: conic-gradient(var(--accent) var(--context-pct), var(--surface-hover) 0);
  border-radius: 50%;
}

.context-ring i {
  width: 12px;
  height: 12px;
  background: var(--surface-glass);
  border-radius: 50%;
}

.context-meter.is-warm .context-ring {
  background: conic-gradient(var(--warning) var(--context-pct), var(--surface-hover) 0);
}

.context-meter.is-hot .context-ring {
  background: conic-gradient(var(--danger) var(--context-pct), var(--surface-hover) 0);
}

.context-meter-copy {
  display: grid;
  line-height: 1.05;
  text-align: left;
}

.context-meter-copy small {
  color: var(--faint);
  font-size: 8.5px;
  font-weight: 650;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.context-meter-copy strong {
  color: inherit;
  font: 600 10px/1.2 var(--font-mono);
}

.workspace-heading {
  min-width: 0;
  display: grid;
  line-height: 1.22;
}

.workspace-location { position: relative; width: fit-content; max-width: 100%; }
.workspace-location summary { display: flex; align-items: center; gap: 4px; min-height: 18px; cursor: pointer; list-style: none; }
.workspace-location summary::-webkit-details-marker { display: none; }
.workspace-location .ui-icon { width: 10px; height: 10px; color: var(--faint); }
.workspace-location[open] .ui-icon { transform: rotate(180deg); }
.workspace-location-detail {
  position: absolute; z-index: 2; inset: calc(100% + 5px) auto auto 0;
  width: max-content; max-width: min(380px, 74vw); padding: 10px 12px;
  display: grid; gap: 5px; color: var(--ink);
  background: var(--surface-raised); border: 1px solid var(--border-strong); border-radius: 9px; box-shadow: var(--shadow-md);
}
.workspace-heading .workspace-location-detail strong { font-size: 11px; color: var(--muted); }
.workspace-location-detail code { font: 12px/1.5 var(--font-mono); overflow-wrap: anywhere; user-select: all; }

.workspace-heading strong,
.workspace-heading span {
  max-width: min(32vw, 430px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-heading strong {
  color: var(--ink-strong);
  font-size: 15px;
  font-weight: 720;
  letter-spacing: -0.015em;
}

.workspace-heading span {
  color: var(--faint);
  font: 500 11px/1.3 var(--font-sans);
}

.icon-button,
.details-button,
.text-button,
.secondary-button {
  border: 0;
}

.icon-button {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  padding: 0;
  color: var(--muted);
  background: transparent;
  border-radius: 9px;
  font-size: 19px;
}

/* Shell controls share one hover cadence with the rest of the UI. */
.icon-button,
.details-button,
.command-trigger,
.session-action,
.copy-code,
.expand-code,
.message-action {
  transition:
    color 140ms ease,
    background 140ms ease,
    border-color 140ms ease;
}

.icon-button:hover {
  color: var(--ink-strong);
  background: var(--surface-hover);
}

.mobile-menu {
  display: none;
}

.mobile-menu .ui-icon,
.details-button .ui-icon {
  width: 16px;
  height: 16px;
}

.model-control {
  position: relative;
  display: block;
}

.connection-state {
  height: 34px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 9px;
  color: var(--faint);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 9px;
  font-size: 11px;
  white-space: nowrap;
}

.connection-state:hover {
  color: var(--ink);
  background: var(--surface-hover);
}

.connection-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--warning);
  box-shadow: 0 0 0 3px var(--warning-soft);
}

.connection-state.is-connected .connection-dot {
  background: var(--success);
  box-shadow: 0 0 0 3px var(--success-soft);
}

.connection-state.is-disconnected .connection-dot {
  background: var(--danger);
  box-shadow: 0 0 0 3px var(--danger-soft);
}

.details-button {
  height: 36px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 10px;
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 10px;
  font-size: 12px;
}

.details-button:hover,
.details-button[aria-expanded="true"] {
  color: var(--ink-strong);
  background: var(--accent-soft);
  border-color: var(--border);
}

.workspace-view > .connection-help {
  grid-row: 2;
}

.workspace-view > .conversation {
  grid-row: 3;
}

`;
