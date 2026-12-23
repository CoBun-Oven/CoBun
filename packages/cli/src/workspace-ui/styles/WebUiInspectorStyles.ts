/** Inspector panels, runtime diagnostics, and settings controls. */
export const WEB_UI_INSPECTOR_STYLES = String.raw`
.inspector-backdrop {
  position: fixed;
  inset: 0;
  z-index: 49;
  width: 100%;
  height: 100%;
  padding: 0;
  background: color-mix(in srgb, var(--scrim) 32%, transparent);
  border: 0;
  cursor: default;
  opacity: 0;
  transition: opacity 180ms ease;
}

.inspector-backdrop[hidden] {
  display: none;
}

.inspector-backdrop.is-open {
  opacity: 1;
}

.inspector {
  position: fixed;
  z-index: 50;
  top: 12px;
  right: 12px;
  bottom: 12px;
  width: min(480px, calc(100vw - 32px));
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  background: var(--surface-raised);
  border: 1px solid var(--border-strong);
  border-radius: 18px;
  box-shadow: var(--shadow-lg);
  opacity: 0;
  pointer-events: none;
  transform: translateX(calc(100% + 28px));
  transition: opacity 180ms ease, transform 220ms cubic-bezier(0.2, 0.75, 0.3, 1);
}

.inspector.is-open {
  opacity: 1;
  pointer-events: auto;
  transform: translateX(0);
}

.inspector-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 22px 24px 14px;
}

.inspector-header h2 {
  margin: 1px 0 0;
  color: var(--ink-strong);
  font-size: 18px;
  letter-spacing: -0.02em;
}

.inspector-kicker {
  color: var(--accent-strong);
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.11em;
}

.inspector-tabs {
  display: flex;
  gap: 24px;
  padding: 0 24px;
  border-bottom: 1px solid var(--border);
}

.inspector-tab {
  position: relative;
  height: 42px;
  padding: 0;
  color: var(--faint);
  background: transparent;
  border: 0;
  font-size: 13px;
  font-weight: 600;
  transition: color 140ms ease;
}

.inspector-tab:hover {
  color: var(--ink);
}

.inspector-tab::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: var(--accent);
  opacity: 0;
  transform: scaleX(0.5);
  transition: opacity 140ms ease, transform 140ms ease;
}

.inspector-tab.is-active {
  color: var(--ink-strong);
}

.inspector-tab.is-active::after {
  opacity: 1;
  transform: scaleX(1);
}

.inspector-content {
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 4px 24px 24px;
  scroll-padding-block: 60px 16px;
}

.inspector-content.has-scroll-before {
  box-shadow: inset 0 12px 18px -18px color-mix(in srgb, var(--accent) 58%, var(--ink));
}

.inspector-content.has-scroll-after {
  box-shadow: inset 0 -12px 18px -18px color-mix(in srgb, var(--accent) 58%, var(--ink));
}

.inspector-content.has-scroll-before.has-scroll-after {
  box-shadow:
    inset 0 12px 18px -18px color-mix(in srgb, var(--accent) 58%, var(--ink)),
    inset 0 -12px 18px -18px color-mix(in srgb, var(--accent) 58%, var(--ink));
}

.tab-panel[hidden] {
  display: none;
}

.detail-section,
.settings-group {
  margin: 0;
  padding: 22px 0;
  border-bottom: 1px solid var(--border);
}

.detail-section:last-child,
.settings-group:last-child {
  border-bottom: 0;
}

.section-heading,
.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.section-heading {
  margin-bottom: 12px;
}

.section-heading h3,
.settings-group h3 {
  margin: 0;
  color: var(--ink-strong);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.section-heading > span {
  color: var(--faint);
  font-size: 9px;
}

.runtime-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
  margin: 0;
}

.runtime-item {
  min-width: 0;
  padding: 10px;
  background: var(--surface-subtle);
  border: 1px solid transparent;
  border-radius: 9px;
}

.runtime-item dt {
  margin-bottom: 2px;
  color: var(--muted);
  font-size: 11px;
  text-transform: uppercase;
}

.runtime-item dd {
  margin: 0;
  overflow: hidden;
  color: var(--ink-strong);
  font: 12px/1.5 var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.review-list {
  display: grid;
  gap: 5px;
}

.review-empty {
  margin: 2px 0;
  color: var(--faint);
  font-size: 11px;
}


.review-row {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  min-height: 30px;
  padding: 5px 7px;
  color: var(--muted);
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 11px;
}

.review-row.is-in_progress {
  color: var(--ink-strong);
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
}

.review-row.is-completed .review-text {
  color: var(--faint);
  text-decoration: line-through;
}

.review-marker {
  color: var(--accent-strong);
  text-align: center;
}

.review-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.review-action {
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--faint);
  background: transparent;
  border: 0;
  border-radius: 6px;
  font-size: 15px;
}

.review-action:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

#reviewPresets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px 6px;
  container-type: inline-size;
}

#reviewPresets button {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 6px 2px;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 400;
  overflow-wrap: anywhere;
  transition: color 150ms ease;
}

#reviewPresets button:not([data-review-preset="comprehensive"]):hover {
  background: transparent;
  color: var(--ink-strong);
}
#reviewPresets .ui-icon { width: 19px; height: 19px; stroke-width: 1.6; color: var(--ink); }

#reviewPresets button:not([data-review-preset="comprehensive"]) > .ui-icon {
  flex: none;
  width: 36px;
  height: 36px;
  padding: 8px;
  border-radius: 50%;
  background: light-dark(rgb(0 0 0 / 4%), rgb(255 255 255 / 6%));
  border: 1px solid light-dark(rgb(0 0 0 / 6.5%), rgb(255 255 255 / 8.5%));
  box-shadow: none;
  color: var(--ink);
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 170ms var(--ui-ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
#reviewPresets button:not([data-review-preset="comprehensive"]):enabled:hover > .ui-icon {
  background: light-dark(rgb(0 0 0 / 8.5%), rgb(255 255 255 / 12%));
  border-color: light-dark(rgb(0 0 0 / 15%), rgb(255 255 255 / 18%));
  color: var(--accent-strong);
  box-shadow: none;
  transform: scale(1.08);
}
#reviewPresets button:not([data-review-preset="comprehensive"]):enabled:active > .ui-icon {
  background: light-dark(rgb(0 0 0 / 11%), rgb(255 255 255 / 15%));
  transform: scale(0.95);
}
#reviewPresets [data-review-preset="comprehensive"] {
  grid-column: 1 / -1;
  flex-direction: row;
  justify-content: space-between;
  padding: 0 6px 0 18px;
  min-height: 76px;
  color: var(--ink-strong);
  font-size: 14.5px;
  font-weight: 600;
  border-radius: 14px;
}

#reviewPresets span { display: inline-flex; align-items: center; gap: 5px; }
#reviewPresets span .ui-icon { width: 15px; height: 15px; color: inherit; }
.review-illustration { width: min(45%, 124px); flex: none; }

/* The four short Chinese labels fit in one row. English needs room for Accessibility. */
@container (max-width: 495px) {
  :root:lang(en) #reviewPresets button:not([data-review-preset="comprehensive"]) {
    grid-column: span 2;
    flex-direction: row;
    justify-content: start;
    padding-inline: 9px;
  }
}

@container (max-width: 234px) {
  #reviewPresets button:not([data-review-preset="comprehensive"]) {
    grid-column: span 2;
    flex-direction: row;
    justify-content: start;
    padding-inline: 9px;
  }
}

.agent-run-list {
  display: grid;
  gap: 7px;
}

.task-center-heading {
  display: grid;
  gap: 4px;
  padding: 2px 2px 4px;
}

.task-center-heading h3,
.task-center-heading p {
  margin: 0;
}

.task-center-heading h3 {
  color: var(--ink-strong);
  font-size: 17px;
  letter-spacing: -0.025em;
}

.task-center-heading p {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.task-overview {
  min-height: 128px;
}

.task-overview-card {
  display: grid;
  gap: 11px;
  padding: 13px;
  overflow: hidden;
  background:
    linear-gradient(
      135deg,
      color-mix(in srgb, var(--accent-soft) 72%, transparent),
      transparent 72%
    ),
    var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
}

.task-overview-card.is-running {
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
  box-shadow: 0 10px 28px color-mix(in srgb, var(--accent) 10%, transparent);
}

.task-overview-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.task-overview-title strong {
  overflow: hidden;
  color: var(--ink-strong);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-overview-status {
  flex: 0 0 auto;
  padding: 3px 7px;
  color: var(--accent-strong);
  background: var(--accent-soft);
  border-radius: 999px;
  font: 8px/1.4 var(--font-mono);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.task-overview-card > p {
  overflow-wrap: anywhere;
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.task-overview-reason {
  display: block;
  margin-top: -5px;
  color: var(--warning-strong, var(--accent-strong));
  font-size: 9px;
  line-height: 1.45;
}

.task-overview-card details {
  min-width: 0;
  color: var(--muted);
  font: 11px/1.5 var(--font-mono);
  overflow-wrap: anywhere;
}
.task-overview-card summary { cursor: pointer; }
.task-overview-card details p {
  white-space: pre-wrap;
  max-height: 12em;
  overflow: auto;
  user-select: text;
}
.task-overview-card details .agent-actions { margin-top: 6px; }

.task-overview-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 0;
}

.task-overview-stats > div {
  display: grid;
  min-width: 0;
  padding: 7px;
  background: color-mix(in srgb, var(--surface-subtle) 84%, transparent);
  border: 1px solid transparent;
  border-radius: 8px;
}

.task-overview-stats dt,
.task-overview-stats small {
  overflow: hidden;
  color: var(--muted);
  font: 11px/1.5 var(--font-sans);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-overview-stats dd {
  margin: 2px 0;
  overflow: hidden;
  color: var(--ink-strong);
  font-size: 11px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-actions {
  display: grid;
  gap: 7px;
}

.task-action-grid {
  display: grid;
  gap: 7px;
}

.task-action-card {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px;
  color: var(--ink);
  text-align: left;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 10px;
  cursor: pointer;
  transition:
    background 140ms ease,
    border-color 140ms ease,
    transform 140ms ease;
}

.task-action-card:hover:not(:disabled) {
  background: var(--surface-hover);
  border-color: var(--border-strong);
  transform: translateY(-1px);
}

.task-action-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.task-action-card:disabled {
  cursor: not-allowed;
  opacity: 0.52;
}

.task-action-card.is-primary {
  background:
    linear-gradient(
      110deg,
      color-mix(in srgb, var(--accent-soft) 72%, transparent),
      transparent 82%
    ),
    var(--surface-subtle);
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
}

.task-action-card strong {
  color: var(--ink-strong);
  font-size: 13px;
}

.task-action-card small {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
}

.agent-card {
  display: grid;
  gap: 5px;
  padding: 9px;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 9px;
}

.agent-card.is-running {
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
}

.agent-card-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.agent-card-heading strong {
  overflow: hidden;
  color: var(--ink-strong);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-status {
  color: var(--faint);
  font: 8px/1.4 var(--font-mono);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.agent-card.is-running .agent-status {
  color: var(--accent-strong);
}

.agent-card.is-completed .agent-status {
  color: var(--success);
}

.agent-card.is-blocked .agent-status {
  color: var(--warning);
}

.agent-card.is-failed .agent-status,
.agent-card.is-aborted .agent-status {
  color: var(--danger);
}

.agent-error-detail {
  margin-top: 4px !important;
  padding: 5px 7px;
  border-radius: 6px;
  background: var(--danger-soft);
  color: var(--danger) !important;
  font: 10.5px/1.4 var(--font-mono);
  white-space: pre-wrap !important;
  word-break: break-word;
  max-height: 78px;
  overflow: auto;
}

.agent-card p {
  margin: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 10px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-meta {
  overflow: hidden;
  color: var(--faint);
  font: 8px/1.45 var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-actions,
.agent-steer-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.agent-steer,
.agent-resume,
.agent-abort,
.agent-steer-send,
.agent-steer-cancel {
  min-height: 36px;
  padding: 7px 10px;
  border: 0;
  border-radius: 7px;
  font-size: 10px;
}

.agent-steer,
.agent-resume,
.agent-steer-send {
  color: var(--accent-strong);
  background: var(--accent-soft);
}

.agent-abort {
  color: var(--danger);
  background: var(--danger-soft);
}

.agent-steer-cancel {
  color: var(--muted);
  background: var(--surface-hover);
}

.agent-steer-editor {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.agent-steer-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 58px;
  max-height: 160px;
  padding: 7px 8px;
  resize: vertical;
  color: var(--ink);
  background: var(--surface-raised);
  border: 1px solid var(--border-strong);
  border-radius: 7px;
  font: 10px/1.45 var(--font-sans);
}

.agent-steer-input:focus {
  border-color: var(--accent);
  outline: 2px solid color-mix(in srgb, var(--accent) 20%, transparent);
  outline-offset: 1px;
}

.agent-steer:disabled,
.agent-resume:disabled,
.agent-abort:disabled,
.agent-steer-send:disabled,
.agent-steer-cancel:disabled {
  opacity: 0.45;
}

.text-button {
  padding: 3px 0;
  color: var(--faint);
  background: transparent;
  font-size: 12px;
}

.text-button:hover {
  color: var(--accent-strong);
}

.activity-list {
  display: grid;
  gap: 5px;
}

.compact-filter-bar {
  width: fit-content;
  margin-bottom: 5px;
}

.compact-filter-bar button {
  min-height: 27px;
  padding-inline: 9px;
  font-size: 9px;
}

.activity-empty {
  margin: 3px 0;
  color: var(--faint);
  font-size: 11px;
  line-height: 1.5;
}

.activity-row {
  position: relative;
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr) auto;
  align-items: start;
  gap: 8px;
  min-height: 28px;
  padding: 5px 0;
  color: var(--muted);
  font-size: 11px;
}

.activity-row::before {
  content: "";
  width: 6px;
  height: 6px;
  margin-top: 5px;
  border-radius: 50%;
  background: var(--faint);
}

.activity-row.is-success::before {
  background: var(--success);
}

.activity-row.is-warning::before {
  background: var(--warning);
}

.activity-row.is-error::before {
  background: var(--danger);
}

.activity-row span:first-of-type {
  overflow-wrap: anywhere;
}

.activity-time {
  color: var(--faint);
  font: 9px/1.6 var(--font-mono);
}

.cache-section {
  cursor: default;
}

.cache-section summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: var(--ink-strong);
  cursor: pointer;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  list-style: none;
  text-transform: uppercase;
}

.cache-section summary::-webkit-details-marker {
  display: none;
}

.cache-section summary span {
  color: var(--faint);
  font: 9px/1.4 var(--font-mono);
  letter-spacing: 0;
  text-transform: none;
}

.cache-section pre {
  margin: 13px 0 0;
  padding: 11px;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--faint) 45%, transparent) transparent;
  color: var(--muted);
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 9px;
  font: 10px/1.55 var(--font-mono);
  white-space: pre-wrap;
}

.settings-group {
  display: grid;
  gap: 12px;
}

.settings-index {
  position: sticky;
  top: -4px;
  z-index: 2;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  margin: 0 -24px;
  padding: 8px 24px;
  background: var(--surface-raised);
  border-bottom: 1px solid var(--border);
}

.settings-index button {
  min-width: 0;
  height: 36px;
  padding: 0 6px;
  overflow: hidden;
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-index button:hover {
  color: var(--ink-strong);
  background: var(--surface-hover);
  border-color: var(--border);
}

.settings-index button[aria-current="location"] {
  color: var(--accent-strong);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 24%, var(--border));
}

.settings-group[tabindex="-1"]:focus-visible {
  outline-offset: -2px;
}

.settings-group[id] {
  scroll-margin-top: 4px;
}

.settings-group > h3 {
  margin-bottom: 2px;
}

.setting-row h3 {
  margin-bottom: 2px;
}

.setting-row p {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.setting-row-stacked {
  display: grid;
  justify-content: stretch;
  gap: 10px;
}

.segmented.language-options {
  width: 100%;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.language-options button {
  min-width: 0;
  padding-inline: 6px;
  white-space: nowrap;
}

.field-label {
  margin-top: 3px;
  color: var(--muted);
  font-size: 12px;
}

.field-control,
.inline-field input {
  width: 100%;
  height: 40px;
  padding: 0 10px;
  color: var(--ink-strong);
  background: var(--surface-raised);
  border: 1px solid var(--border-strong);
  border-radius: 9px;
  font-size: 13px;
}

.inline-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 7px;
}

.secondary-button {
  height: 40px;
  padding: 0 12px;
  color: var(--ink-strong);
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 9px;
  font-size: 13px;
  font-weight: 600;
}

.secondary-button:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.segmented,
.theme-options {
  display: grid;
  gap: 5px;
  padding: 4px;
  background: var(--surface-subtle);
  border: 1px solid transparent;
  border-radius: 10px;
}

.segmented {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.theme-options {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.segmented button,
.theme-options button {
  min-width: 0;
  height: 34px;
  padding: 0 5px;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: 7px;
  font-size: 12px;
}

.segmented button:hover,
.theme-options button:hover {
  color: var(--ink-strong);
}

.segmented button.is-active,
.theme-options button.is-active {
  color: var(--ink-strong);
  background: var(--surface-raised);
  box-shadow: var(--shadow-sm);
  font-weight: 650;
}

.permission-summary {
  margin: 0;
  padding: 9px 10px;
  color: var(--muted);
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.55;
}

.permission-summary.is-full-access {
  color: var(--ink-strong);
  background: color-mix(in srgb, var(--success) 8%, var(--surface-subtle));
  border-color: color-mix(in srgb, var(--success) 32%, var(--border));
}

.permission-summary.is-warning {
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 8%, var(--surface-subtle));
  border-color: color-mix(in srgb, var(--warning) 30%, var(--border));
}

.switch {
  position: relative;
  width: 34px;
  height: 20px;
  flex: 0 0 auto;
}

.switch input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.switch-track {
  position: absolute;
  inset: 0;
  background: light-dark(rgb(0 0 0 / 10%), rgb(255 255 255 / 13%));
  border: 1px solid light-dark(rgb(0 0 0 / 9%), rgb(255 255 255 / 12%));
  border-radius: 999px;
  transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease;
}

.switch-track::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  background: #ffffff;
  border: 0.5px solid light-dark(rgb(0 0 0 / 10%), transparent);
  border-radius: 50%;
  box-shadow: none;
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.switch input:checked + .switch-track {
  background: var(--accent);
  border-color: var(--accent);
}

.switch input:checked + .switch-track::after {
  transform: translateX(14px);
}

.switch input:focus-visible + .switch-track {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.search-dependencies {
  display: grid;
  gap: 8px;
  transition: opacity 150ms ease;
}

.search-dependencies.is-disabled {
  opacity: 0.48;
}

.changes-list,
.checkpoint-list,
.verification-list {
  display: grid;
  gap: 7px;
}

.compact-filter-input {
  min-height: 34px;
  margin-bottom: 8px;
  font-size: 11px;
}


.change-card {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface-raised);
}

.change-card summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 38px;
  padding: 0 10px;
  cursor: pointer;
  list-style: none;
}

.change-card summary::-webkit-details-marker { display: none; }
.change-card summary::after {
  content: "›";
  color: var(--muted);
  transition: transform 140ms ease;
}
.change-card[open] summary::after { transform: rotate(90deg); }

.change-card summary strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 600 11px/1.3 var(--font-mono);
}

.change-card summary span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  white-space: nowrap;
  margin-left: auto;
  color: var(--muted);
  font-size: 10.5px;
}

.change-diff-stats {
  font: 550 10.5px/1 var(--font-mono);
  font-style: normal;
  color: var(--ink);
  opacity: 0.8;
}

.section-heading-tools {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.changes-toggle-all {
  font-size: 11px;
  padding: 0 4px;
  min-height: 20px;
}

.change-diff {
  max-height: 320px;
  margin: 0;
  padding: 8px 0;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--faint) 45%, transparent) transparent;
  color: var(--ink);
  background: var(--surface-subtle);
  border-block: 1px solid var(--border);
  font: 11px/1.55 var(--font-mono);
  white-space: pre;
}

.change-diff-line {
  display: block;
  min-width: 100%;
  width: max-content;
  padding: 0 10px;
  min-height: 1.55em;
  box-sizing: border-box;
}

.change-diff-line.is-added {
  color: color-mix(in srgb, var(--success) 62%, var(--ink-strong));
  background: var(--success-soft);
}

.change-diff-line.is-deleted {
  color: color-mix(in srgb, var(--danger) 62%, var(--ink-strong));
  background: var(--danger-soft);
}

.change-diff-line.is-hunk {
  color: var(--accent-strong);
  background: var(--accent-soft);
}

.change-actions {
  display: flex;
  gap: 7px;
  justify-content: flex-end;
  padding: 7px;
}

.change-restore,
.change-copy,
.checkpoint-rewind {
  height: 29px;
  font-size: 10px;
}

.checkpoint-row,
.verification-row {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 8px 9px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface-raised);
}

.checkpoint-row > span,
.verification-row > span:last-child {
  display: grid;
  min-width: 0;
  gap: 2px;
}

.checkpoint-row strong,
.verification-row strong,
.checkpoint-row small,
.verification-row small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.checkpoint-row strong,
.verification-row strong { font-size: 11.5px; }
.checkpoint-row small,
.verification-row small { color: var(--muted); font-size: 11px; }
.checkpoint-title-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.checkpoint-row button { margin-left: auto; flex: 0 0 auto; }
.verification-marker,
.verification-row > span:first-child { color: var(--muted); font-weight: 700; flex: none; }
.verification-row.is-error .verification-marker,
.verification-row.is-error > span:first-child { color: var(--danger); }
.verification-row.is-success .verification-marker,
.verification-row.is-success > span:first-child { color: var(--success); }
.verification-card { display: block; padding: 0; overflow: hidden; }
.verification-card > summary {
  display: flex; align-items: center; gap: 9px; padding: 8px 10px; cursor: pointer; list-style: none;
}
.verification-card > summary::-webkit-details-marker { display: none; }
.verification-card > summary > span:last-child { display: grid; min-width: 0; gap: 2px; flex: 1; }
.verification-card-body { padding: 0 10px 9px; display: grid; gap: 7px; }
.verification-detail {
  margin: 0; padding: 8px 9px; max-height: 180px; overflow: auto;
  border-radius: 7px; border: 1px solid var(--border); background: var(--surface-subtle);
  color: var(--ink); font: 10.5px/1.5 var(--font-mono); white-space: pre-wrap; word-break: break-word;
}
.verification-actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; }
.verification-copy { height: 22px; padding: 0 8px; font-size: 11px; border-radius: 999px; }

.export-trace-button {
  width: 100%;
  margin-top: 2px;
}

`;
