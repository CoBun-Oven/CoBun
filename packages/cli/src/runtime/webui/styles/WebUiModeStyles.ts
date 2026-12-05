/** Shared chat/task navigation and desktop title-bar integration. */
export const WEB_UI_MODE_STYLES = String.raw`
.app-shell { padding: 0; gap: 0; background: var(--canvas-deep); }
.workspace-view { border: 0; border-radius: 0; box-shadow: none; grid-template-rows: 46px auto minmax(0, 1fr); }
.sidebar { padding: 0 16px 14px; gap: 11px; background: var(--sidebar); border-right: 1px solid var(--border); }
.topbar { height: 46px; min-height: 46px; background: var(--canvas); box-shadow: none; }
.brand-row { height: 46px; flex: 0 0 46px; }
.brand-version, .connection-state.is-connected { display: none; }
.brand-name { font: 750 17px/1 var(--font-ui, system-ui); letter-spacing: -.035em; }
.mode-switch {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  background: var(--canvas-deep);
  border-radius: 13px;
}
.mode-switch button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 34px;
  color: var(--muted);
  border: 0;
  background: transparent;
  border-radius: 9px;
  font-weight: 600;
}
.mode-switch button:hover { color: var(--ink-strong); background: var(--sidebar-surface); }
.mode-switch button[aria-pressed="true"] { background: var(--surface-raised); color: var(--accent-strong); box-shadow: var(--shadow-sm); }
.new-task-button { min-height: 40px; border-radius: 10px; background: var(--accent-soft); border-color: transparent; color: var(--accent-strong); }
.new-task-button:hover { background: var(--surface-hover); }
.project-heading { margin-top: 5px; padding-inline: 6px 1px; }
.session-row { border-radius: 9px; }
.session-row.is-active::before { display: none; }
.recent-session { min-height: 36px; }
.mode-switch .ui-icon, #openTaskFolder .ui-icon { width: 16px; height: 16px; }
[data-chat-only="true"] .mode-switch,
[data-mode="chat"] :is(.settings-group:has(#settingsAgentProfileSelect),.settings-group:has(#permissionSegments),#settingsCapabilities,[data-settings-target="settingsCapabilities"]) { display: none; }
[data-mode="chat"] :is(.task-label,.current-project-row,#projectArchiveList,#recentProjectsShell,#newProjectButton,.workspace-location,.workspace-tools,#contextMeter,#contextPickerButton,.composer-select-control,.composer-hint,.suggestion-grid),
[data-mode="task"] .chat-label,
.choosing-project :is(#conversation,#projectSection,#newTaskButton,.workspace-heading,.workspace-tools,#contextMeter) { display: none; }
[data-mode="chat"] .project-chat-body { margin: 0; padding: 0; border: 0; }
.conversation::before { display: none; }
.empty-state {
  width: min(700px, calc(100% - 48px));
  justify-content: center;
  padding: 36px 0 clamp(42px, 9vh, 100px);
}
.empty-heading { flex-direction: column; align-items: flex-start; gap: 16px; }
.empty-heading h1, #taskLanding h1 {
  font-family: var(--font-ui, system-ui);
  font-size: clamp(25px, 3.6vw, 42px);
  font-weight: 700;
  letter-spacing: -.035em;
  line-height: 1.12;
  text-wrap: balance;
}
.empty-heading .welcome-mark { width: 50px; height: 50px; }
[data-mode="chat"] .empty-state { width: min(640px, calc(100% - 48px)); }
[data-mode="chat"] .empty-heading { align-items: center; text-align: center; }
[data-mode="chat"] .empty-heading h1 { max-width: 30ch; }
.empty-composer-slot { margin-top: 25px; }
.composer, .empty-composer-slot .composer {
  border-radius: 16px;
  box-shadow: none;
  background: var(--surface-raised);
  backdrop-filter: none;
}
.composer:focus-within, .empty-composer-slot .composer:focus-within { border-color: var(--accent); box-shadow: none; }
#prompt::placeholder { color: var(--muted); }
#prompt { caret-color: var(--accent-strong); }
.send-button { border-radius: 50%; box-shadow: none; }
.suggestion-grid { column-gap: 16px; }
.suggestion-card { background: transparent; border-radius: 9px; }
[data-mode="chat"] .workspace-view:has(.empty-state:not([hidden])) #workspaceName { visibility: hidden; }
[data-mode="chat"] .composer-toolbar { border: 0; flex-wrap: nowrap; }
[data-mode="chat"] .composer-tools { order: -1; flex: 0 0 auto; }
[data-mode="chat"] .composer-models { flex: 1 1 auto; }
[data-mode="chat"] #attachmentButton > span:not(.context-chip-count) { display: none; }
[data-mode="chat"] #attachmentButton { width: 32px; justify-content: center; }
.workspace-heading { display: flex; align-items: center; flex-direction: row; gap: 8px; min-width: 0; }
.workspace-heading strong { font-size: 14px; }
.workspace-tool > span { display: none; }
#taskLanding:not([hidden]) { grid-row: 3; align-self: center; justify-self: center; text-align: center; padding: 20px 20px 12vh; }
#taskLanding > .ui-icon { width: 34px; height: 34px; color: var(--accent); }
#taskLanding h1 { max-width: 24ch; margin: 14px auto 8px; }
#taskLanding p { margin: 0 0 22px; color: var(--muted); }
#openTaskFolder { display: inline-flex; align-items: center; gap: 8px; min-height: 38px; padding-inline: 14px; color: var(--canvas); background: var(--accent-strong); border: 0; }
#openTaskFolder:hover { background: color-mix(in srgb, var(--accent-strong) 86%, var(--ink)); }
[data-desktop="true"] .brand-row { padding-left: 72px; }
[data-desktop="true"] .brand-row .brand-mark { display: none; }
[data-desktop="true"] .brand-row .sidebar-collapse-button { order: -1; margin: 0; }
[data-desktop="true"] :is(.sidebar-collapsed,.sidebar-workbench-collapsed) .topbar { padding-left: 82px; }
@media (max-width: 900px) { [data-desktop="true"] .topbar { padding-left: 82px; } }
@media (max-width: 560px) {
  .workspace-view { grid-template-rows: calc(46px + env(safe-area-inset-top)) auto minmax(0, 1fr); }
  .topbar { height: calc(46px + env(safe-area-inset-top)); }
}
@media (max-width: 540px) {
  .empty-state, [data-mode="chat"] .empty-state { width: calc(100% - 28px); padding-block: 24px 36px; }
  .empty-heading .welcome-mark { width: 44px; height: 44px; }
  .empty-composer-slot { margin-top: 18px; }
  [data-mode="chat"] .composer-models { gap: 0; }
  [data-mode="chat"] .provider-control { max-width: 42%; }
}
@media (max-height: 540px) {
  .sidebar { gap: 5px; padding-bottom: 7px; }
  .brand-row { height: 40px; flex-basis: 40px; }
  .mode-switch { padding: 3px; }
  .mode-switch button { min-height: 30px; }
  .new-task-button { min-height: 35px; }
  .sidebar-footer { padding-top: 3px; }
  .sidebar-footer .nav-button { min-height: 30px; }
  .empty-state, [data-mode="chat"] .empty-state { justify-content: flex-start; padding-block: 20px 30px; }
  #taskLanding:not([hidden]) { padding-bottom: 20px; }
}
@media (max-height: 360px) {
  .empty-state, [data-mode="chat"] .empty-state { padding-block: 8px 12px; }
  .empty-heading { gap: 6px; }
  .empty-heading h1, #taskLanding h1 { font-size: 21px; }
  .empty-heading .welcome-mark { width: 26px; height: 26px; }
  .empty-composer-slot { margin-top: 8px; }
}
`;
