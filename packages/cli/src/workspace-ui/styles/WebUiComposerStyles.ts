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

/* Lift composer popovers above floating scroll controls (.message-navigation, z-index 15). */
.composer-dock:has(:is(.slash-command-menu, .context-picker):not([hidden])) {
  z-index: 22;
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
  top: -36px;
  bottom: 0;
  /* Soft pure feather mist so scrolled bottom text separates cleanly from the composer and jump button. */
  background: linear-gradient(
    to bottom,
    transparent 0%,
    light-dark(rgb(255 255 255 / 78%), rgb(23 22 21 / 78%)) 22px,
    var(--workspace-pure) 38px,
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
  border-color: rgba(255, 248, 238, 0.13);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) #composer .slash-command-menu {
    background: rgba(30, 27, 24, 0.98);
    border-color: rgba(255, 248, 238, 0.13);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
  }
}

@keyframes composer-sheet-in {
  from {
    opacity: 0;
    transform: translateY(var(--sheet-offset, 5px)) scale(0.985);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

/* The landing composer opens downward when room permits and flips upward dynamically in short viewports. */
.slash-command-menu[data-placement="bottom"],
.empty-composer-slot .slash-command-menu:not([data-placement="top"]) {
  top: calc(100% + 8px);
  bottom: auto;
  --sheet-offset: -4px;
}

.slash-command-menu[data-placement="top"] {
  top: auto;
  bottom: calc(100% + 8px);
  --sheet-offset: 5px;
}

.empty-composer-slot .slash-command-results {
  max-height: min(236px, 32vh);
}

.slash-command-heading,
.slash-command-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0;
  color: var(--muted);
  font-size: 11px;
}

.slash-command-heading {
  padding: 7px 13px 6px;
  background: transparent;
  border-bottom: 1px solid light-dark(rgb(0 0 0 / 5.5%), rgb(255 255 255 / 7%));
  letter-spacing: 0.01em;
  text-transform: none;
}

.slash-command-heading strong {
  font-weight: 500;
}

.slash-command-heading span {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 5px;
  background: light-dark(rgb(0 0 0 / 4.5%), rgb(255 255 255 / 7%));
  border: 0;
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1;
  color: var(--faint);
}

.slash-command-results {
  max-height: min(288px, 44vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  padding: 5px;
  display: grid;
  gap: 2px;
}

.slash-command-results.has-scroll-after {
  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 14px), rgb(0 0 0 / 28%) 100%);
  mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 14px), rgb(0 0 0 / 28%) 100%);
}

.slash-command-results.has-scroll-before {
  -webkit-mask-image: linear-gradient(to bottom, rgb(0 0 0 / 28%) 0, #000 12px, #000 100%);
  mask-image: linear-gradient(to bottom, rgb(0 0 0 / 28%) 0, #000 12px, #000 100%);
}

.slash-command-results.has-scroll-before.has-scroll-after {
  -webkit-mask-image: linear-gradient(to bottom, rgb(0 0 0 / 28%) 0, #000 12px, #000 calc(100% - 14px), rgb(0 0 0 / 28%) 100%);
  mask-image: linear-gradient(to bottom, rgb(0 0 0 / 28%) 0, #000 12px, #000 calc(100% - 14px), rgb(0 0 0 / 28%) 100%);
}

.slash-command-results::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.slash-command-option {
  width: 100%;
  min-height: 32px;
  display: grid;
  grid-template-columns: minmax(168px, 0.45fr) minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 4px 8px;
  color: var(--ink);
  background: transparent;
  border: 0;
  border-radius: 9px;
  text-align: left;
  transition: background-color 120ms ease, color 120ms ease, transform 130ms var(--ui-ease-spring, ease);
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
  overflow: hidden;
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-family: var(--font-mono);
  white-space: nowrap;
}

.slash-command-invocation strong {
  flex: 0 0 auto;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--accent-strong);
  font-size: 12.5px;
  font-weight: 560;
}

.slash-command-invocation small {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  color: var(--faint);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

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
  transition: opacity 120ms ease;
}

.conversation:has(:is(.slash-command-menu, .context-picker):not([hidden])) .message-navigation {
  opacity: 0;
  pointer-events: none;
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
  background: light-dark(rgb(255 254 252 / 94%), rgb(36 33 30 / 94%));
  -webkit-backdrop-filter: blur(18px) saturate(1.45);
  backdrop-filter: blur(18px) saturate(1.45);
  border: 1px solid light-dark(rgb(28 25 23 / 11%), rgb(255 248 238 / 15%));
  border-radius: 50%;
  box-shadow:
    inset 0 1px 0 light-dark(rgb(255 255 255 / 92%), rgb(255 252 246 / 12%)),
    0 4px 14px light-dark(rgb(28 22 16 / 10%), rgb(0 0 0 / 38%));
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateY(6px);
  transition: opacity 140ms ease, transform 150ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms ease, border-color 140ms ease, background-color 140ms ease;
}

.jump-bottom:hover {
  color: var(--ink-strong);
  background: light-dark(#ffffff, #302c28);
  border-color: light-dark(rgb(28 25 23 / 18%), rgb(255 248 238 / 24%));
  transform: translateY(0) scale(1.06);
}

.jump-bottom:active:not(:disabled) {
  transform: translateY(0) scale(0.94);
}

.jump-bottom.is-visible {
  display: grid;
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translateY(0);
}

.jump-bottom .ui-icon {
  width: 14px;
  height: 14px;
}

.jump-earlier {
  min-height: 28px;
  display: none;
  align-items: center;
  gap: 6px;
  padding: 0 11px;
  color: var(--muted);
  background: light-dark(rgb(255 254 252 / 94%), rgb(36 33 30 / 94%));
  -webkit-backdrop-filter: blur(18px) saturate(1.45);
  backdrop-filter: blur(18px) saturate(1.45);
  border: 1px solid light-dark(rgb(28 25 23 / 11%), rgb(255 248 238 / 15%));
  border-radius: 999px;
  box-shadow:
    inset 0 1px 0 light-dark(rgb(255 255 255 / 92%), rgb(255 252 246 / 12%)),
    0 4px 14px light-dark(rgb(28 22 16 / 10%), rgb(0 0 0 / 38%));
  font-size: 11px;
  white-space: nowrap;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateY(6px);
  transition:
    opacity 140ms ease,
    transform 140ms var(--ui-ease-spring, cubic-bezier(0.22, 1, 0.36, 1)),
    color 140ms ease,
    border-color 140ms ease,
    background-color 140ms ease;
}

.jump-earlier.is-visible {
  display: inline-flex;
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translateY(0);
}

.jump-earlier:hover {
  color: var(--ink-strong);
  background: light-dark(#ffffff, #302c28);
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border-strong));
}

.jump-earlier:active:not(:disabled) {
  transform: translateY(0) scale(0.96);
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
  gap: 5px;
  min-height: 26px;
  padding: 3px 9px 3px 11px;
  border: 1px solid light-dark(rgb(0 0 0 / 8.5%), rgb(255 255 255 / 11%));
  border-radius: 999px;
  color: var(--ink);
  background: light-dark(#ffffff, #25221f);
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, transform 130ms cubic-bezier(0.22, 1, 0.36, 1);
}

#verificationResultButton::after {
  content: "›";
  font-size: 13px;
  line-height: 1;
  color: var(--faint);
  transition: transform 150ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms ease;
}

#verificationResultButton:hover {
  color: var(--ink-strong);
  background: light-dark(#f5f5f3, #2d2925);
  border-color: light-dark(rgb(0 0 0 / 16%), rgb(255 255 255 / 19%));
}

#verificationResultButton:hover::after {
  color: var(--muted);
  transform: translateX(2px);
}

#verificationResultButton:active {
  transform: scale(0.97);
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
