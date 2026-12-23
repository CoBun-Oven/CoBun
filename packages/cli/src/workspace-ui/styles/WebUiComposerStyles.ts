import { WEB_UI_QUEUE_STYLES } from "../prompt-queue/Styles.js";

/** Prompt composer, run state, and conversation navigation controls. */
export const WEB_UI_COMPOSER_STYLES = String.raw`
.composer-models { display: flex; align-items: center; gap: 2px; flex: 1 1 auto; min-width: 0; }
.composer-models .select-trigger { height: 32px; width: auto; max-width: 100%; border-color: transparent; background: transparent; box-shadow: none; font-size: 12px; }
.composer-models .provider-select-trigger { max-width: 145px; color: var(--muted); }
.composer-models .provider-control { flex: 0 1 auto; max-width: 145px; }
.composer-models .model-control { min-width: 0; flex: 0 1 auto; }
.composer-models .model-select-trigger { max-width: min(320px, 100%); width: fit-content; }
.composer-models .select-trigger:hover { background: var(--surface-hover); }
.composer-dock {
  position: relative;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  width: min(var(--composer-width), calc(100% - 32px));
  margin: 0 auto;
  padding: 0 16px calc(20px + env(safe-area-inset-bottom));
  z-index: 14;
}

.composer-anchor {
  display: contents;
}

.empty-composer-slot {
  width: 100%;
  margin-top: 24px;
}

.empty-composer-slot .composer-dock {
  width: 100%;
  padding: 0;
}

.empty-composer-slot .composer {
  border-radius: 14px;
  box-shadow: var(--shadow-sm);
}

.empty-composer-slot .composer-dock::before {
  display: none;
}

.empty-composer-slot .turn-status {
  justify-content: flex-start;
}

.composer-dock::before {
  content: "";
  position: absolute;
  z-index: -1;
  left: 0;
  right: 0;
  top: -28px;
  bottom: 0;
  /* Soft pure feather mist so scrolled bottom text separates cleanly from the composer and jump button. */
  background: linear-gradient(
    to bottom,
    transparent 0%,
    light-dark(rgb(255 255 255 / 86%), rgb(23 22 21 / 86%)) 22px,
    var(--workspace-pure) 100%
  );
  pointer-events: none;
}

.conversation:has(.prompt-queue:not([hidden])) .message-column {
  padding-bottom: 58px;
}

.turn-status {
  min-height: 23px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 16px;
  color: var(--muted);
  font-size: 11px;
}

.turn-status:empty {
  display: none;
}

.turn-status.is-working::before {
  content: "";
  width: 7px;
  height: 7px;
  border: 2px solid color-mix(in srgb, var(--accent) 28%, transparent);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 720ms linear infinite;
}

.composer {
  position: relative;
  padding: 14px 14px 10px;
  background: color-mix(in srgb, var(--surface-raised) 97%, transparent);
  border: 1px solid var(--border-strong);
  border-radius: 14px;
  box-shadow: var(--shadow-sm);
  -webkit-backdrop-filter: blur(18px) saturate(118%);
  backdrop-filter: blur(18px) saturate(118%);
  transition: border-color 160ms ease, background 160ms ease, box-shadow 160ms ease, transform 160ms ease;
}

.slash-command-menu {
  position: absolute;
  z-index: 28;
  left: -1px;
  right: -1px;
  bottom: calc(100% + 8px);
  overflow: hidden;
  color: var(--ink);
  background: var(--surface-raised);
  border: 1px solid var(--border);
  border-radius: var(--ui-radius-md, 14px);
  box-shadow: var(--ui-elev-popover, var(--shadow-md));
  animation: composer-sheet-in 160ms var(--ui-ease-spring, cubic-bezier(0.22, 1, 0.36, 1)) both;
}

:root[data-theme="dark"] #composer .slash-command-menu {
  background: rgba(30, 27, 24, 0.98);
  border-color: rgba(255, 248, 238, 0.14);
  box-shadow:
    0 18px 42px rgba(0, 0, 0, 0.48),
    0 2px 8px rgba(0, 0, 0, 0.26),
    inset 0 0.5px 0 rgba(255, 248, 238, 0.12);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) #composer .slash-command-menu {
    background: rgba(30, 27, 24, 0.98);
    border-color: rgba(255, 248, 238, 0.14);
    box-shadow:
      0 18px 42px rgba(0, 0, 0, 0.48),
      0 2px 8px rgba(0, 0, 0, 0.26),
      inset 0 0.5px 0 rgba(255, 248, 238, 0.12);
  }
}

@keyframes composer-sheet-in {
  from {
    opacity: 0;
    transform: translateY(5px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

/* The landing composer has ample space below; opening downward keeps the
   command heading visible instead of letting the application topbar clip it. */
.empty-composer-slot .slash-command-menu {
  top: calc(100% + 8px);
  bottom: auto;
}

.empty-composer-slot .slash-command-results {
  max-height: min(230px, 32vh);
}

.slash-command-heading,
.slash-command-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0;
  color: var(--faint);
  font-size: 10.5px;
}

.slash-command-heading {
  padding: 8px 12px 7px;
  background: var(--bar-surface);
  border-bottom: 1px solid var(--paper-edge);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.slash-command-heading span {
  display: inline-grid;
  place-items: center;
  min-width: 19px;
  height: 19px;
  padding: 0 5px;
  border-radius: 6px;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1;
  color: var(--muted);
}

.slash-command-results {
  max-height: min(300px, 44vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  padding: 6px;
  display: grid;
  gap: 2px;
}

.slash-command-results::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.slash-command-option {
  width: 100%;
  min-height: 34px;
  display: grid;
  grid-template-columns: minmax(145px, 0.38fr) minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 5px 10px;
  color: var(--ink);
  background: transparent;
  border: 0;
  border-radius: var(--ui-radius-sm, 10px);
  text-align: left;
  transition: background-color 140ms var(--ui-ease-spring, ease), color 140ms ease, transform 140ms var(--ui-ease-spring, ease);
}

.slash-command-option:active:not(:disabled) {
  transform: scale(0.99);
}

.slash-command-option[aria-selected="true"],
.slash-command-option:hover {
  background: var(--accent-soft);
}

.slash-command-invocation {
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-family: var(--font-mono);
  white-space: nowrap;
}

.slash-command-invocation strong {
  color: var(--accent-strong);
  font-size: 12.5px;
  font-weight: 600;
}

.slash-command-invocation small,
.slash-command-description {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.slash-command-empty {
  margin: 0;
  padding: 22px 14px;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
}

.slash-command-hint {
  justify-content: flex-start;
  padding: 7px 11px 8px;
  border-top: 1px solid var(--border);
}

#prompt {
  display: block;
  width: 100%;
  min-height: 26px;
  max-height: 210px;
  resize: none;
  overflow-y: auto;
  padding: 1px 4px 4px;
  color: var(--ink-strong);
  background: transparent;
  border: 0;
  outline: 0;
  font-size: 14.5px;
  line-height: 1.5;
}

@media (max-width: 620px) {
  .slash-command-option {
    grid-template-columns: 1fr;
    min-height: 36px;
    gap: 2px;
    padding: 5px 9px;
  }
}

.empty-composer-slot #prompt {
  min-height: clamp(28px, 3.2vh, 34px);
  font-size: 14.5px;
}

#prompt::placeholder {
  color: color-mix(in srgb, var(--muted) 46%, transparent);
}


.composer-toolbar {
  container: composer-toolbar / inline-size;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  padding-top: 5px;
}

.composer-tools {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 5px;
}

@media (max-width: 420px) {
  .composer-chip {
    gap: 4px;
    padding-inline: 7px;
  }

  .composer-select-trigger {
    gap: 4px;
    padding-inline: 7px;
  }
}

.composer-chip,
.composer-select-trigger {
  height: var(--ui-h-sm, 28px);
  flex: 0 0 auto;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-subtle) 38%, transparent);
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm, 10px);
  font-size: 11px;
  line-height: 1;
  transition: color 140ms ease, background-color 140ms ease, border-color 140ms ease, transform 140ms var(--ui-ease-spring, ease);
}

.composer-chip:active:not(:disabled),
.composer-select-trigger:active:not(:disabled) {
  transform: scale(0.98);
}

.composer-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 9px;
}

.composer-chip .ui-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.web-status-dot {
  width: 6px;
  height: 6px;
  background: var(--faint);
  border-radius: 50%;
}

.composer-chip[aria-pressed="true"] .web-status-dot {
  background: var(--accent-strong);
  box-shadow: 0 0 0 3px var(--accent-glow);
}

.composer-chip:hover,
.composer-chip[aria-pressed="true"],
.composer-select-trigger:hover,
.composer-select-control.is-open .composer-select-trigger {
  color: var(--ink-strong);
  background: var(--surface-subtle);
  border-color: var(--border);
}

.composer-chip[aria-pressed="true"] {
  color: var(--accent-strong);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 20%, var(--border));
}

.composer-select-control {
  flex: 0 0 auto;
}

.composer-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}

.queue-button {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  padding: 0;
  color: var(--accent-strong);
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  border-radius: var(--ui-radius-sm, 10px);
  font-size: 18px;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, transform 140ms var(--ui-ease-spring, ease);
}

.queue-button:hover {
  background: color-mix(in srgb, var(--accent-soft) 78%, var(--accent));
}
.queue-button:active:not(:disabled) { transform: scale(0.98); }
.queue-button:disabled { opacity: 0.42; cursor: not-allowed; }
.queue-button[hidden] { display: none; }

${WEB_UI_QUEUE_STYLES}

.attachment-shelf {
  margin: 0 13px 8px;
}

.attachment-shelf[hidden] { display: none; }

.attachment-list {
  display: flex;
  gap: 7px;
  overflow-x: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  padding-bottom: 2px;
}

.attachment-list::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.attachment-card {
  position: relative;
  width: 132px;
  min-width: 132px;
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) 22px;
  align-items: center;
  gap: 7px;
  padding: 5px 6px 5px 5px;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: var(--ui-radius-sm, 10px);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.attachment-card:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.attachment-card img {
  width: 34px;
  height: 34px;
  object-fit: cover;
  border-radius: var(--ui-radius-xs, 7px);
}

.attachment-card > span { display: grid; min-width: 0; gap: 2px; }
.attachment-card strong,
.attachment-card small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.attachment-card strong { color: var(--ink-strong); font-size: 10.5px; font-weight: 550; }
.attachment-card small { color: var(--muted); font-size: 9.5px; font-variant-numeric: tabular-nums; }
.attachment-card button {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  padding: 0;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: var(--ui-radius-xs, 7px);
  transition: color 140ms ease, background-color 140ms ease, transform 140ms var(--ui-ease-spring, ease);
}
.attachment-card button:hover {
  color: var(--ink-strong);
  background: var(--surface-raised);
}
.attachment-card button:active {
  transform: scale(0.94);
}

.composer.is-dragging,
.composer.drag-over {
  border-color: color-mix(in srgb, var(--accent) 68%, var(--border-strong));
  background: color-mix(in srgb, var(--accent-soft) 45%, var(--surface-raised));
  box-shadow: 0 0 0 3px var(--accent-glow), var(--shadow-sm);
}

.send-button {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  padding: 0;
  color: var(--surface);
  background: var(--accent-strong);
  border: 0;
  border-radius: 11px;
  font-size: 17px;
  line-height: 1;
  -webkit-font-smoothing: antialiased;
  box-shadow: var(--shadow-sm);
  transition: background 140ms ease, transform 140ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms ease;
}

.send-button:hover {
  background: color-mix(in srgb, var(--accent-strong) 82%, var(--ink-strong));
  transform: translateY(-1px);
}

.send-button:active:not(:disabled) {
  transform: scale(0.94);
}

.send-button:disabled {
  color: var(--faint);
  background: var(--surface-subtle);
  box-shadow: none;
  cursor: not-allowed;
  transform: none;
}

.send-button.is-stop {
  color: var(--danger);
  background: var(--danger-soft);
  border: 1px solid color-mix(in srgb, var(--danger) 24%, transparent);
  font-size: 11px;
}

.app-shell.is-disconnected .composer {
  border-color: color-mix(in srgb, var(--danger) 22%, var(--border));
  box-shadow: var(--shadow-sm);
}

.message-navigation {
  position: absolute;
  /* Anchor to the message row, not a fixed estimate of composer height. */
  grid-row: 1 / 2;
  left: 50%;
  bottom: 12px;
  z-index: 15;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100% - 24px);
  transform: translateX(-50%);
}

.conversation:has(.approval-panel:not([hidden])) .message-progress.is-running {
  display: none;
}
.conversation:has(.approval-panel:not([hidden])) .thinking-block.is-thinking * {
  animation-play-state: paused;
}

/* Keep scroll controls clear of a decision in short windows. */
.conversation:has(.approval-panel:not([hidden])) {
  grid-template-rows: minmax(min(96px, 20dvh), 1fr) auto auto;
}
.conversation:has(.approval-panel:not([hidden])) .message-navigation {
  position: static;
  grid-row: 2;
  justify-self: center;
  transform: none;
}
.jump-bottom {
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  display: none;
  place-items: center;
  padding: 0;
  color: var(--muted);
  background: light-dark(#ffffff, #25221f);
  border: 1px solid light-dark(rgb(0 0 0 / 11%), rgb(255 255 255 / 13%));
  border-radius: 50%;
  box-shadow: none;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateY(8px);
  transition: opacity 140ms ease, transform 150ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms ease, border-color 140ms ease, background-color 140ms ease;
}

.jump-bottom:hover {
  color: var(--ink-strong);
  background: light-dark(#f4f4f2, #2f2b27);
  border-color: light-dark(rgb(0 0 0 / 19%), rgb(255 255 255 / 22%));
  transform: translateY(0) scale(1.06);
}

.jump-bottom.is-visible {
  display: grid;
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translateY(0);
}

.jump-bottom .ui-icon {
  width: 15px;
  height: 15px;
}

.jump-earlier {
  min-height: 32px;
  display: none;
  align-items: center;
  gap: 6px;
  padding: 0 11px;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-raised) 88%, transparent);
  -webkit-backdrop-filter: blur(10px) saturate(1.4);
  backdrop-filter: blur(10px) saturate(1.4);
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  box-shadow: var(--shadow-sm);
  font-size: 11px;
  white-space: nowrap;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateY(8px);
  transition:
    opacity 140ms ease,
    transform 140ms ease,
    color 140ms ease,
    border-color 140ms ease;
}

.jump-earlier.is-visible {
  display: inline-flex;
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translateY(0);
}

.jump-earlier:hover {
  color: var(--ink);
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border-strong));
}

.jump-earlier .ui-icon {
  width: 14px;
  height: 14px;
}

.message-action.is-copied,
.copy-code.is-copied {
  color: var(--accent-strong);
}

.message-action:active:not(:disabled),
.copy-code:active:not(:disabled),
.expand-code:active:not(:disabled),
.jump-bottom:active:not(:disabled),
.jump-earlier:active:not(:disabled) {
  transform: scale(0.97);
}

#verificationResultButton {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  color: var(--muted);
  background: transparent;
  font-size: 12px;
  font-weight: 500;
  transition: background-color 140ms ease, color 140ms ease;
}

#verificationResultButton:hover {
  color: var(--ink-strong);
  background: var(--surface-hover);
}

:root[data-theme="dark"] #verificationResultButton {
  color: color-mix(in srgb, var(--ink) 80%, var(--muted));
}

:root[data-theme="dark"] #verificationResultButton:hover {
  color: var(--ink-strong);
  background: rgba(255, 248, 238, 0.08);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) #verificationResultButton {
    color: color-mix(in srgb, var(--ink) 80%, var(--muted));
  }

  :root:not([data-theme="light"]) #verificationResultButton:hover {
    color: var(--ink-strong);
    background: rgba(255, 248, 238, 0.08);
  }
}

:root[data-input-mode="pointer"] :is(
  .composer-chip,
  .composer-select-trigger,
  .slash-command-option,
  .context-result,
  .context-picker-close,
  .paste-preview-btn,
  .chip-pasted-trigger,
  .chip-pasted-remove,
  .queue-button,
  .send-button,
  .message-action,
  .copy-code,
  .expand-code,
  .jump-bottom,
  .jump-earlier,
  #verificationResultButton,
  #clearQueueButton
):focus-visible {
  outline: none;
  box-shadow: none;
}

`;
