/** Conversation messages, rich content, tools, and empty-state styles. */
export const WEB_UI_CONVERSATION_STYLES = String.raw`
.reply-versions {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  height: 24px;
  padding: 0 3px;
  margin-inline-end: 4px;
  border-radius: 999px;
  background: light-dark(rgb(0 0 0 / 3.8%), rgb(255 255 255 / 6%));
  border: 1px solid light-dark(rgb(0 0 0 / 6%), rgb(255 255 255 / 8%));
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.reply-version-count {
  padding: 0 3px;
  letter-spacing: -0.01em;
}
.reply-versions .message-action {
  min-width: 18px;
  width: 18px;
  height: 18px;
  margin: 0;
  padding: 0;
  display: inline-grid;
  place-items: center;
  border-radius: 999px;
  color: var(--muted);
  transition: background-color 130ms ease, color 130ms ease, transform 130ms var(--ui-ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.reply-versions .message-action:first-child { margin-inline-start: 0; }
.reply-versions .message-action:hover:not(:disabled) {
  background: light-dark(rgb(0 0 0 / 7%), rgb(255 255 255 / 11%));
  color: var(--ink-strong);
}
.reply-versions .message-action:disabled {
  opacity: 0.32;
  cursor: default;
}
.reply-versions .message-action svg {
  width: 12px;
  height: 12px;
  display: block;
}
.history-gap {
  align-self: center;
  margin: 12px auto;
  color: var(--muted);
}

.conversation {
  position: relative;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  overflow: hidden;
}

/* Keep history and every composer action reachable when stacked panels grow. */
.conversation.has-messages {
  grid-template-rows: minmax(min(96px, 20dvh), 1fr) auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-padding-block: 12px;
  scrollbar-width: thin;
}

.message-scroll {
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.message-scroll::-webkit-scrollbar,
.inspector-content::-webkit-scrollbar {
  width: 9px;
}

.message-scroll::-webkit-scrollbar-thumb,
.inspector-content::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--faint) 48%, transparent);
  border: 3px solid transparent;
  border-radius: 9px;
  background-clip: padding-box;
}

.message-scroll:hover::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--muted) 66%, transparent);
  background-clip: padding-box;
}

.message-scroll.has-scroll-before {
  box-shadow: inset 0 12px 18px -18px color-mix(in srgb, var(--accent) 58%, var(--ink));
}

.message-scroll.has-scroll-after {
  box-shadow: inset 0 -12px 18px -18px color-mix(in srgb, var(--accent) 58%, var(--ink));
}

.message-scroll.has-scroll-before.has-scroll-after {
  box-shadow:
    inset 0 12px 18px -18px color-mix(in srgb, var(--accent) 58%, var(--ink)),
    inset 0 -12px 18px -18px color-mix(in srgb, var(--accent) 58%, var(--ink));
}

.control-turn {
  width: fit-content;
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  align-self: center;
  padding: 7px 11px;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-raised) 90%, transparent);
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 11px;
  box-shadow: none;
}

.control-turn code {
  overflow: hidden;
  color: var(--ink);
  font: 600 11px/1.4 var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.control-turn-indicator {
  width: 7px;
  height: 7px;
  flex: 0 0 auto;
  background: var(--accent);
  border-radius: 50%;
}

.control-turn.is-running .control-turn-indicator {
  width: 9px;
  height: 9px;
  background: transparent;
  border: 2px solid color-mix(in srgb, var(--accent) 28%, transparent);
  border-top-color: var(--accent);
  animation: spin 720ms linear infinite;
}

.control-turn.is-failed .control-turn-indicator {
  background: var(--danger);
}

.control-turn.is-aborted .control-turn-indicator {
  background: var(--warning);
}

.control-turn-label {
  color: var(--faint);
  white-space: nowrap;
}

.message-column {
  width: min(var(--content-width), calc(100% - 56px));
  min-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 21px;
  margin: 0 auto;
  padding: 34px 0 40px;
}

.message-column:empty {
  display: none;
}

.message {
  position: relative;
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  animation: message-in 220ms ease-out both;
}

.message-content {
  min-width: 0;
}

.message.assistant .message-content {
  max-width: min(100%, 800px);
}

.message-outcome {
  margin-bottom: 6px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
  font-weight: 500;
}

.message-outcome.reply-failed { color: var(--danger); }

.message-attachment {
  display: inline-flex;
  align-items: center;
  max-width: 220px;
  margin: 5px 5px 0 0;
  padding: 5px 8px;
  overflow: hidden;
  color: var(--muted);
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 8px;
  font: 9px/1.3 var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.message.user .message-content {
  justify-self: end;
  width: fit-content;
  max-width: min(680px, 78%);
  padding: 12px 16px;
  color: var(--ink-strong);
  background: color-mix(in srgb, var(--accent-soft) 64%, var(--surface-raised));
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  border-radius: 16px 16px 5px 16px;
  box-shadow: var(--shadow-sm);
}

.rich-text {
  min-width: 0;
  color: var(--ink);
  font-size: 15.25px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}

.rich-text > :first-child {
  margin-top: 0;
}

.rich-text > :last-child {
  margin-bottom: 0;
}

.rich-text p {
  margin: 0.72em 0;
}

.rich-text h1,
.rich-text h2,
.rich-text h3 {
  margin: 1.35em 0 0.55em;
  color: var(--ink-strong);
  line-height: 1.28;
  letter-spacing: -0.02em;
}

.rich-text h1 {
  font-size: 21px;
}

.rich-text h2 {
  font-size: 17px;
}

.rich-text h3 {
  font-size: 15px;
}

.rich-text ul,
.rich-text ol {
  margin: 0.72em 0;
  padding-left: 1.5em;
}

.rich-text li {
  margin: 0.32em 0;
  padding-left: 0.2em;
}

.rich-text li::marker {
  color: var(--brand-ink);
  font-variant-numeric: tabular-nums;
}

.rich-text blockquote {
  margin: 0.9em 0;
  padding: .54em .88em;
  color: var(--muted);
  border-left: 3px solid color-mix(in srgb, var(--brand-crust) 60%, var(--border));
  border-radius: 0 var(--ui-radius-sm) var(--ui-radius-sm) 0;
  background: color-mix(in srgb, var(--brand-crust) 5%, transparent);
}

.rich-text a {
  color: var(--accent-strong);
  text-decoration: none;
  padding: 1px 4px;
  margin-inline: -4px;
  border-radius: 5px;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
  transition: background-color 140ms ease, color 140ms ease;
}

.rich-text a:hover {
  text-decoration: none;
  background: light-dark(rgb(47 107 95 / 10%), rgb(122 179 167 / 15%));
}

.rich-text a:active {
  background: light-dark(rgb(47 107 95 / 16%), rgb(122 179 167 / 22%));
}

:root[data-input-mode="pointer"] .rich-text a:focus-visible {
  outline: none;
  box-shadow: none;
}

.rich-text code:not(.code-block code) {
  padding: 1.5px 5.5px;
  color: var(--ink-strong);
  background: light-dark(rgb(28 25 23 / 4.8%), rgb(255 248 238 / 8%));
  border: 0;
  border-radius: 5px;
  font: 0.86em/1.45 var(--font-mono);
}

.table-scroll {
  width: 100%;
  margin: 14px 0;
  overflow-x: auto;
  --scroll-paper: var(--surface-raised);
  border: 1px solid var(--paper-edge);
  border-radius: var(--ui-radius-md);
  box-shadow: var(--desk-card-shadow);
  scrollbar-width: thin;
}

.table-scroll:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 62%, transparent);
  outline-offset: 2px;
}

.rich-table {
  width: max-content;
  min-width: 100%;
  border-collapse: collapse;
  color: var(--ink);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
}

.rich-table th,
.rich-table td {
  min-width: 5em;
  padding: 9px clamp(10px, 1.3vw, 14px);
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid light-dark(rgb(0 0 0 / 7%), rgb(255 255 255 / 8.5%));
}

.rich-table tbody tr:last-child td {
  border-bottom: 0;
}

.rich-table th {
  color: var(--ink-strong);
  background: light-dark(#f7f7f6, #22201e);
  font-size: 12px;
  font-weight: 600;
}

.rich-table tbody tr:nth-child(even) td {
  background: light-dark(rgb(0 0 0 / 1.8%), rgb(255 255 255 / 2.6%));
}

@media (hover: hover) {
  .rich-table tbody tr:hover td {
    background: light-dark(rgb(0 0 0 / 3.4%), rgb(255 255 255 / 5%));
  }
}

.message-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  margin-top: 6px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.4;
}

.message-model {
  min-width: 0;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.message-model:empty { display: none; }
.message-timestamp {
  flex-shrink: 0;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.message-actions :is(.message-model, .message-timestamp):not(:first-child) {
  margin-inline-start: 6px;
}

/* Keep conversation surfaces clean. Reveal message actions smoothly on pointer hover or keyboard focus. */
@media (hover: hover) and (pointer: fine) and (min-width: 561px) {
  .message:not(:hover, :focus-within) :is(.message-model, .message-timestamp),
  .message:not(:hover, :focus-within) .message-actions {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .message-actions, .message-model, .message-timestamp {
    transition: opacity 120ms ease;
  }
}

.message-action {
  min-width: 54px;
  height: 27px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 0 8px;
  color: var(--faint);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
  font-size: 10.5px;
}

.message-action:hover {
  color: var(--ink-strong);
  background: var(--surface-subtle);
  border-color: var(--border);
}

.code-block {
  position: relative;
  margin: 14px 0;
  overflow: hidden;
  color: var(--code-ink);
  background: light-dark(#f7f7f6, #1c1b1a);
  border: 1px solid light-dark(rgb(0 0 0 / 7.5%), rgb(255 255 255 / 9%));
  border-radius: var(--ui-radius-md);
  box-shadow: none;
}

.code-header {
  min-height: 35px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 8px 0 14px;
  color: var(--muted);
  background: light-dark(#f2f2f0, #22201e);
  border-bottom: 1px solid light-dark(rgb(0 0 0 / 6%), rgb(255 255 255 / 7.5%));
  font: 11px/1 var(--font-mono);
}

.code-identity,
.code-actions {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.code-language {
  color: var(--ink-strong);
  font: 580 12px/1.25 var(--font-sans);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.code-actions { flex: none; }
.code-identity { overflow: hidden; }

.code-metadata {
  min-width: 0;
  overflow: hidden;
  color: var(--faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.copy-code,
.expand-code {
  height: 24px;
  padding: 0 9px;
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  font: 500 11px/1 var(--font-sans);
  box-shadow: none;
  transition: background-color 140ms ease, color 140ms ease, transform 130ms var(--ui-ease-spring, ease);
}

.copy-code {
  background: transparent;
  box-shadow: none;
}

.copy-code.is-copied {
  background: light-dark(rgb(0 0 0 / 5.5%), rgb(255 255 255 / 9%));
  color: var(--accent-strong);
}

.copy-code:hover,
.expand-code:hover {
  color: var(--ink-strong);
  background: light-dark(rgb(0 0 0 / 5.5%), rgb(255 255 255 / 8%));
}

.copy-code:active:not(:disabled),
.expand-code:active:not(:disabled) {
  transform: scale(0.95);
}

.code-frame {
  position: relative;
}

.code-viewport {
  --scroll-paper: light-dark(#f7f7f6, #1c1b1a);
  max-height: 620px;
  overflow: auto;
  scrollbar-color: var(--border-strong) transparent;
  scrollbar-width: thin;
  transition: max-height 180ms ease;
}

/* Each local cover masks its stationary shadow at the corresponding scroll limit. */
.table-scroll, .code-viewport {
  --scroll-shade: light-dark(rgb(28 25 23 / 4.5%), rgb(0 0 0 / 24%));
  background:
    linear-gradient(to right, var(--scroll-paper) 50%, transparent) left / 20px 100% no-repeat local,
    linear-gradient(to left, var(--scroll-paper) 50%, transparent) right / 20px 100% no-repeat local,
    linear-gradient(to right, var(--scroll-shade), transparent) left / 10px 100% no-repeat scroll,
    linear-gradient(to left, var(--scroll-shade), transparent) right / 10px 100% no-repeat scroll,
    var(--scroll-paper);
}

.code-viewport:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 64%, transparent);
  outline-offset: -2px;
}

.code-block.is-collapsed .code-viewport {
  max-height: 310px;
  overflow-y: hidden;
}

.code-block.is-collapsed .code-frame::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  height: 56px;
  background: linear-gradient(transparent, var(--code));
  pointer-events: none;
}

.code-lines {
  display: block;
  min-width: max-content;
  padding: 11px 0 13px;
  color: inherit;
  font: 12px/1.62 var(--font-mono);
  tab-size: 2;
}

.code-line {
  position: relative;
  display: block;
  min-width: 100%;
  min-height: 1.62em;
  padding: 0 16px 0 46px;
  white-space: pre;
}

.code-line::before {
  content: attr(data-line);
  position: absolute;
  left: 0;
  width: 34px;
  color: var(--faint);
  font-size: 11px;
  text-align: right;
  user-select: none;
}

.code-line-text {
  white-space: pre;
}

.token-comment {
  color: var(--muted);
  font-style: italic;
}

.token-string {
  color: var(--success);
}

.token-keyword {
  color: var(--code-keyword);
}

.token-number,
.token-literal {
  color: var(--code-number);
}

.token-function {
  color: var(--accent-strong);
}

.token-property {
  color: var(--code-property);
}

.code-line.is-addition {
  color: var(--success);
  background: color-mix(in srgb, var(--success) 9%, transparent);
  box-shadow: inset 3px 0 rgba(79, 172, 104, 0.52);
}

.code-line.is-deletion {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 9%, transparent);
  box-shadow: inset 3px 0 rgba(214, 92, 82, 0.5);
}

.code-line.is-hunk {
  color: var(--code-property);
  background: rgba(84, 125, 168, 0.14);
}

.code-line.is-diff-file {
  color: var(--muted);
  font-weight: 650;
}

.code-block.is-shell .code-line {
  padding-left: 15px;
}
.code-block.is-shell .code-metadata {
  display: none;
}
.code-block.is-shell .code-line::before {
  content: none;
}
.code-block.is-shell .code-language {
  display: inline-flex;
  gap: 7px;
  align-items: center;
  color: var(--muted);
}
.code-block.is-shell .code-language::before {
  content: "❯_";
  font: 600 11px/1 var(--font-mono);
  color: var(--accent);
}

.thinking-block {
  margin: 7px 0 14px;
  color: var(--muted);
}

.thinking-block summary {
  width: fit-content;
  min-height: 28px;
  display: inline-flex;
  align-items: center;
  padding: 4px 9px;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-subtle) 72%, transparent);
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  font-size: 12px;
  list-style: none;
}

.thinking-block summary::-webkit-details-marker {
  display: none;
}

.thinking-block summary::before {
  content: "›";
  display: inline-block;
  margin-right: 7px;
  transition: transform 140ms ease;
}

.thinking-block[open] summary::before {
  transform: rotate(90deg);
}

.thinking-body {
  max-height: 260px;
  margin-top: 7px;
  padding: 5px 12px 9px 15px;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--faint) 45%, transparent) transparent;
  color: var(--faint);
  border-left: 2px solid var(--border-strong);
  font-size: 12px;
  white-space: pre-wrap;
}

.tool-card {
  margin: 11px 0;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-raised) 86%, var(--surface-subtle));
  border: 1px solid var(--border-strong);
  border-radius: 11px;
  font-size: 12px;
  overflow: hidden;
  transition: border-color 140ms ease, background 140ms ease;
}

.tool-card[open] {
  background: color-mix(in srgb, var(--surface-raised) 86%, transparent);
  border-color: var(--border-strong);
}

.tool-card-summary {
  min-height: 42px;
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 9px;
  padding: 8px 11px;
  cursor: default;
  list-style: none;
}

.tool-card.has-detail .tool-card-summary {
  cursor: pointer;
}

.tool-card-summary::-webkit-details-marker {
  display: none;
}

.tool-name {
  min-width: 0;
  overflow: hidden;
  color: var(--ink-strong);
  font: 600 11.5px/1.3 var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tool-context {
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tool-outcome {
  color: var(--faint);
  font-size: 10.5px;
}

.tool-chevron {
  width: 14px;
  color: var(--faint);
  font-size: 16px;
  text-align: center;
  transition: transform 140ms ease;
}

.tool-card:not(.has-detail) .tool-chevron {
  visibility: hidden;
}

.tool-card[open] .tool-chevron {
  transform: rotate(90deg);
}

.tool-detail {
  max-height: 210px;
  margin: 0;
  /* Align the detail body with the tool name: 10px padding + 7px dot + 9px gap. */
  padding: 10px 12px 12px 26px;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--faint) 45%, transparent) transparent;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-subtle) 62%, transparent);
  border-top: 1px solid var(--border);
  font: 10.5px/1.58 var(--font-mono);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.tool-status {
  width: 7px;
  height: 7px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--warning);
  box-shadow: 0 0 0 3px var(--warning-soft);
}

.tool-card.is-success .tool-status {
  background: var(--success);
  box-shadow: 0 0 0 3px var(--success-soft);
}

.tool-card.is-success .tool-outcome {
  color: var(--success);
}

.tool-card.is-error .tool-status {
  background: var(--danger);
  box-shadow: 0 0 0 3px var(--danger-soft);
}

.tool-card.is-error .tool-outcome {
  color: var(--danger);
}

.tool-batch {
  margin: 11px 0;
  overflow: hidden;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-subtle) 72%, transparent);
  border: 1px solid var(--border);
  border-radius: 11px;
}

.tool-batch-summary {
  min-height: 40px;
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 9px;
  padding: 8px 11px;
  cursor: pointer;
  list-style: none;
}

.tool-batch-summary::-webkit-details-marker {
  display: none;
}

.tool-batch-summary strong {
  color: var(--ink-strong);
  font-size: 11.5px;
}

.tool-batch-count {
  min-width: 30px;
  padding: 2px 7px;
  color: var(--accent-strong);
  background: var(--accent-soft);
  border-radius: 999px;
  font: 600 10.5px/1.4 var(--font-mono);
  text-align: center;
}

.tool-batch:not([open]) > .tool-batch-body { display: none; }
.tool-batch-body {
  padding: 1px 9px 9px;
  border-top: 1px solid var(--border);
}

.tool-batch-body .tool-card {
  margin: 8px 0 0;
  background: var(--surface-raised);
}

.tool-batch.is-success > .tool-batch-summary .tool-status {
  background: var(--success);
  box-shadow: 0 0 0 3px var(--success-soft);
}

.tool-batch[open] > .tool-batch-summary .tool-chevron {
  transform: rotate(90deg);
}

.stream-caret > p:last-child::after,
.stream-caret > h1:last-child::after,
.stream-caret > h2:last-child::after,
.stream-caret > h3:last-child::after,
.stream-caret > h4:last-child::after,
.stream-caret > h5:last-child::after,
.stream-caret > h6:last-child::after,
.stream-caret > blockquote:last-child::after,
.stream-caret > ul:last-child > li:last-child::after,
.stream-caret > ol:last-child > li:last-child::after,
.stream-caret > .table-scroll:last-child tbody tr:last-child td:last-child::after,
.stream-caret
  > .code-block:last-child
  .code-line:last-child
  .code-line-text::after {
  content: "";
  display: inline-block;
  width: 6px;
  height: 1.15em;
  margin-left: 3px;
  vertical-align: -0.2em;
  background: var(--accent);
  border-radius: 1px;
  animation: caret 900ms steps(1) infinite;
}

.message-progress {
  width: fit-content;
  min-height: 29px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 1px 0 7px;
  padding: 0 10px;
  color: var(--muted);
  background: color-mix(in srgb, var(--surface-subtle) 78%, transparent);
  border: 1px solid var(--border);
  border-radius: 9px;
  font-size: 11px;
}

.message-progress[hidden] {
  display: none;
}

.message-progress-indicator {
  width: 9px;
  height: 9px;
  flex: 0 0 auto;
  border: 2px solid color-mix(in srgb, var(--accent) 28%, transparent);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 720ms linear infinite;
}

.message-progress.is-success .message-progress-indicator,
.message-progress.is-warning .message-progress-indicator,
.message-progress.is-error .message-progress-indicator {
  border: 0;
  animation: none;
}

.message-progress.is-success .message-progress-indicator {
  background: var(--success);
  box-shadow: 0 0 0 3px var(--success-soft);
}

.message-progress.is-warning .message-progress-indicator {
  background: var(--warning);
  box-shadow: 0 0 0 3px var(--warning-soft);
}

.message-progress.is-error .message-progress-indicator {
  background: var(--danger);
  box-shadow: 0 0 0 3px var(--danger-soft);
}

.empty-state {
  width: min(var(--composer-width), calc(100% - clamp(40px, 7vw, 96px)));
  min-height: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  margin: 0 auto;
  padding: clamp(52px, 7.5vh, 84px) 0 clamp(36px, 6vh, 64px);
  text-align: left;
}

.empty-state[hidden] {
  display: none;
}

.empty-heading {
  display: flex;
  align-items: center;
  gap: 14px;
}

.welcome-mark {
  width: 40px;
  height: 40px;
  color: var(--accent-strong);
}

.empty-state h1 {
  max-width: 24ch;
  margin: 0;
  color: var(--ink-strong);
  font-size: clamp(36px, 2.75vw, 48px);
  font-weight: 720;
  letter-spacing: -0.045em;
  line-height: 1.08;
}

.connection-help {
  display: none;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 11px;
  margin: 0;
  padding: 9px 24px;
  color: var(--ink);
  background: color-mix(in srgb, var(--danger-soft) 72%, var(--surface));
  border-bottom: 1px solid color-mix(in srgb, var(--danger) 18%, var(--border));
  text-align: left;
  z-index: 14;
}

.app-shell.is-reconnecting .connection-help,
.app-shell.is-disconnected .connection-help {
  display: grid;
}

.app-shell.is-reconnecting .connection-help {
  color: var(--ink);
  background: color-mix(in srgb, var(--accent-soft) 78%, var(--surface));
  border-bottom-color: color-mix(in srgb, var(--accent) 22%, var(--border));
}

.app-shell.is-reconnecting .connection-help-icon {
  color: var(--accent-strong);
  background: color-mix(in srgb, var(--accent) 13%, transparent);
}

.app-shell.is-reconnecting .connection-help button {
  color: var(--accent-strong);
  border-color: color-mix(in srgb, var(--accent) 24%, var(--border));
}

.connection-help-icon {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-radius: 8px;
  font: 700 11px/1 var(--font-mono);
}

.connection-help > span:nth-child(2) {
  min-width: 0;
  display: grid;
  gap: 2px;
}

.connection-help strong {
  color: var(--ink-strong);
  font-size: 11px;
}

.connection-help small {
  color: var(--muted);
  font-size: 10px;
  line-height: 1.4;
}

.connection-help button {
  height: 30px;
  padding: 0 10px;
  color: var(--danger);
  background: var(--surface-raised);
  border: 1px solid color-mix(in srgb, var(--danger) 18%, var(--border));
  border-radius: 7px;
  font-size: 10px;
  font-weight: 650;
}

.suggestion-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 11px;
  margin-top: 14px;
  text-align: left;
}

.suggestion-card {
  min-width: 0;
  min-height: 66px;
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 11px 14px;
  color: var(--ink);
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  text-align: left;
  box-shadow: none;
  transition: background 150ms ease, border-color 150ms ease, transform 150ms ease, box-shadow 150ms ease;
}

.suggestion-card:hover {
  background: var(--surface-raised);
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
  box-shadow: none;
}

.suggestion-icon {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  color: var(--accent-strong);
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 16%, var(--border));
  border-radius: 9px;
  font: 600 12px/1 var(--font-mono);
}

.suggestion-icon .ui-icon {
  width: 16px;
  height: 16px;
  stroke-width: 1.7;
}

.suggestion-copy {
  min-width: 0;
  display: grid;
  gap: 2px;
}

.suggestion-copy strong {
  color: var(--ink-strong);
  font-size: 13px;
  font-weight: 650;
}

.suggestion-copy small {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}


`;
