/** Shared pending message controls, including the single-message layout. */
export const WEB_UI_QUEUE_STYLES = String.raw`
.prompt-queue {
  display: grid;
  gap: 4px;
  margin: 0 13px 8px;
  padding: 4px 8px;
  border: 1px solid light-dark(rgb(28 25 23 / 7.5%), rgb(255 248 238 / 9.5%));
  border-radius: 13px;
  background: light-dark(rgb(28 25 23 / 2.6%), rgb(255 248 238 / 4.2%));
}

#promptQueue {
  position: relative;
  gap: 4px;
  padding: 4px 8px;
}

.prompt-queue > summary,
#promptQueue > summary {
  cursor: pointer;
  min-height: 28px;
  padding: 3px 6px;
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.25;
}

#promptQueue > summary > span:first-child {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

#queueCount {
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

/* Keep space for the clear button between the count and disclosure arrow. */
#promptQueue[open]:not(.is-single) #queueCount {
  flex: none;
  margin-inline-end: 88px;
}

#promptQueue > summary::after {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  line-height: 1;
}

.prompt-queue:not([open]) { display: block; }
#promptQueue:not([open]) > .prompt-queue-header,
#promptQueue.is-single :is(#queueCount, .prompt-queue-header, .prompt-queue-number, [data-queue-action="move-up"], [data-queue-action="move-down"]) {
  display: none;
}

.prompt-queue.is-single .prompt-queue-row {
  grid-template-columns: minmax(0, 1fr) auto;
  padding-inline-start: 6px;
}

.composer-actions .queue-button { width: auto; padding-inline: 6px; font-size: 11px; }
.prompt-queue[hidden] { display: none; }

.prompt-queue-header {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  color: var(--muted);
  font-size: 11px;
  letter-spacing: 0;
}

#promptQueue[open] > .prompt-queue-header {
  position: absolute;
  top: 4px;
  right: 32px;
  height: 28px;
  margin: 0;
  pointer-events: none;
}

.prompt-queue-header button,
#clearQueueButton {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  text-transform: none;
  letter-spacing: 0;
  transition: background-color 140ms ease, color 140ms ease;
}

#clearQueueButton:hover {
  color: var(--ink-strong);
  background: var(--surface-hover);
}

:root[data-theme="dark"] #clearQueueButton:hover {
  background: rgba(255, 248, 238, 0.08);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) #clearQueueButton:hover {
    background: rgba(255, 248, 238, 0.08);
  }
}

.prompt-queue-list {
  display: grid;
  gap: 4px;
  --queue-row: 32px;
  --queue-rows: 4;
  grid-auto-rows: max-content;
  max-height: calc((var(--queue-row) + 4px) * var(--queue-rows) - 4px);
  scroll-snap-type: y proximity;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
}

.prompt-queue-list::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.prompt-queue-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  align-items: center;
  gap: 5px;
  min-height: var(--queue-row);
  scroll-snap-align: start;
  padding: 3px 5px;
  color: var(--ink);
  background: var(--surface-raised);
  border: 1px solid light-dark(rgb(28 25 23 / 5.5%), rgb(255 248 238 / 7%));
  border-radius: 9px;
  font-size: 11.5px;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.prompt-queue-row:hover {
  border-color: light-dark(rgb(28 25 23 / 11%), rgb(255 248 238 / 13%));
}

.prompt-queue-number { color: var(--faint); text-align: center; }
.prompt-queue-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.prompt-queue-actions {
  display: flex;
  align-items: center;
  gap: 1px;
}

.prompt-queue-actions button {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: 7px;
  font-size: 12px;
  transition: background-color 130ms ease, color 130ms ease, transform 120ms var(--ui-ease-spring, ease);
}
.prompt-queue-actions button:active:not(:disabled) { transform: scale(0.92); }

.prompt-queue-actions button:hover:not(:disabled),
.prompt-queue-actions button:focus-visible {
  color: var(--ink);
  background: var(--surface-hover);
}

.prompt-queue-actions button:disabled { opacity: 0.28; cursor: not-allowed; }
.prompt-queue-actions button:last-child:hover:not(:disabled) { color: var(--danger); }

.prompt-queue-row.is-editing {
  align-items: start;
  padding-block: 6px;
}

.prompt-queue-editor {
  width: 100%;
  min-height: 48px;
  max-height: 112px;
  resize: vertical;
  padding: 7px 8px;
  color: var(--ink);
  background: var(--surface);
  border: 1px solid var(--accent);
  border-radius: 7px;
  font: inherit;
  line-height: 1.45;
}

.prompt-queue-edit-actions {
  display: grid;
  gap: 4px;
}

.prompt-queue-edit-actions button {
  min-height: 26px;
  padding: 2px 9px;
  color: var(--muted);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
  font-size: 11px;
  white-space: nowrap;
}

.prompt-queue-edit-actions button:first-child {
  color: var(--accent-strong);
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
}

.prompt-queue-actions button[hidden] { display: none; }
.prompt-queue-actions svg { width: 15px; height: 15px; }
.queue-indicator {
  display: inline-flex;
  align-items: center;
  vertical-align: text-bottom;
  gap: 2px;
  margin-inline-start: 6px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.queue-indicator svg { width: 13px; height: 13px; }
.prompt-queue-number { font-size: 11px; font-variant-numeric: tabular-nums; }
.prompt-queue-editor { min-width: 0; font-size: 12px; }

@media (max-height: 760px), (max-width: 560px) {
  .prompt-queue-list { --queue-rows: 3; }
}
@media (max-height: 640px) {
  .prompt-queue-list { --queue-rows: 2; }
}
@media (max-width: 560px) {
  .prompt-queue { margin-inline: 4px; }
}
.prompt-queue-list:has(.is-editing) {
  max-height: clamp(110px, 23dvh, 184px);
  scroll-snap-type: none;
}
@media (pointer: coarse) {
  .prompt-queue-list { --queue-row: 44px; }
  #promptQueue > summary { min-height: 40px; }
  #promptQueue[open] > .prompt-queue-header { height: 40px; }
  #clearQueueButton { height: 40px; }
  .prompt-queue-row { padding-block: 2px; }
  .prompt-queue-actions button { width: 40px; height: 40px; }
  .prompt-queue-actions svg { width: 17px; height: 17px; }
  .prompt-queue-edit-actions button { min-height: 40px; }
  .prompt-queue-editor { min-height: 84px; }
}
`;
