/** Design tokens, theme variants, and shared browser defaults. */
export const WEB_UI_FOUNDATION_STYLES = String.raw`
:root {
  color-scheme: light;
  /* Keep the warmest paper on the navigation side and the clearest behind text. */
  --canvas: #fffefb;
  --canvas-deep: #eeeae3;
  --sidebar: #f2efe9;
  --sidebar-ink: #1c1917;
  --sidebar-muted: #59534c;
  --sidebar-faint: #6c645c;
  --sidebar-border: rgba(28, 25, 23, 0.085);
  --sidebar-surface: rgba(255, 255, 255, 0.56);
  --sidebar-active: rgba(255, 255, 255, 0.86);
  --surface: #f8f6f2;
  --surface-raised: #ffffff;
  --surface-subtle: #f3f0ea;
  --surface-hover: #ebe7e0;
  --surface-glass: rgba(255, 254, 251, 0.95);
  --ink: #24211e;
  --ink-strong: #1c1917;
  --muted: #625c55;
  --faint: #6f675f;
  --border: rgba(28, 25, 23, 0.085);
  --border-strong: rgba(28, 25, 23, 0.15);
  --accent: #2f6b5f;
  --accent-strong: #1f4f46;
  --accent-soft: #e4efec;
  --accent-glow: rgba(47, 107, 95, 0.15);
  --brand-crust: #c87932;
  --brand-ink: #894b19;
  --brand-coral: var(--brand-crust);
  --brand-coral-soft: #f5eadf;
  --success: #2d6e47;
  --success-soft: #e3f0e7;
  --warning: #b46e18;
  --warning-soft: #f5ebd8;
  --danger: #b84442;
  --danger-soft: #f7e4e2;
  --code: var(--surface);
  --code-ink: var(--ink-strong);
  --code-keyword: #82467d;
  --code-number: #905425;
  --code-property: #375d96;
  --shadow-sm: 0 1px 2px rgba(36, 26, 16, 0.035), 0 4px 14px rgba(36, 26, 16, 0.035);
  --shadow-md: 0 8px 24px rgba(36, 26, 16, 0.085), 0 2px 5px rgba(36, 26, 16, 0.04);
  --shadow-lg: 0 22px 56px rgba(36, 26, 16, 0.15), 0 4px 14px rgba(36, 26, 16, 0.065);
  --scrim: rgba(20, 17, 14, 0.26);
  --sidebar-width: clamp(232px, 14vw, 258px);
  --content-width: 880px;
  --composer-width: 900px;
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 18px;
  --radius-xl: 24px;
  --font-sans: -apple-system, system-ui, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
  --font-mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace;
}

:root[data-theme="dark"] {
  color-scheme: dark;
  --canvas: #191715;
  --canvas-deep: #13110f;
  --sidebar: #141210;
  --sidebar-ink: #f2eee8;
  --sidebar-muted: #b3aba1;
  --sidebar-faint: #9e958b;
  --sidebar-border: rgba(255, 248, 238, 0.08);
  --sidebar-surface: rgba(255, 248, 238, 0.055);
  --sidebar-active: rgba(255, 248, 238, 0.105);
  --surface: #1e1b18;
  --surface-raised: #221f1c;
  --surface-subtle: #26231f;
  --surface-hover: #302c27;
  --surface-glass: rgba(34, 31, 28, 0.82);
  --ink: #dbd5cd;
  --ink-strong: #f5f2ed;
  --muted: #b3aba1;
  --faint: #a1988f;
  --border: rgba(255, 248, 238, 0.085);
  --border-strong: rgba(255, 248, 238, 0.16);
  --accent: #7ab3a7;
  --accent-strong: #9ccdc3;
  --accent-soft: #21302c;
  --accent-glow: rgba(122, 179, 167, 0.18);
  --brand-crust: #e2b170;
  --brand-ink: var(--brand-crust);
  --brand-coral: var(--brand-crust);
  --brand-coral-soft: #382c1e;
  --success: #79bc88;
  --success-soft: #213125;
  --warning: #e4b769;
  --warning-soft: #362c1c;
  --danger: #e88984;
  --danger-soft: #3a2423;
  --code-keyword: #d6a1d2;
  --code-number: #efbb89;
  --code-property: #92b5ed;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.22);
  --shadow-md: 0 14px 38px rgba(0, 0, 0, 0.32), 0 2px 8px rgba(0, 0, 0, 0.22);
  --shadow-lg: 0 24px 72px rgba(0, 0, 0, 0.5), 0 4px 18px rgba(0, 0, 0, 0.28);
  --scrim: rgba(0, 0, 0, 0.5);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --canvas: #191715;
    --canvas-deep: #13110f;
    --sidebar: #141210;
    --sidebar-ink: #f2eee8;
    --sidebar-muted: #b3aba1;
    --sidebar-faint: #9e958b;
    --sidebar-border: rgba(255, 248, 238, 0.08);
    --sidebar-surface: rgba(255, 248, 238, 0.055);
    --sidebar-active: rgba(255, 248, 238, 0.105);
    --surface: #1e1b18;
    --surface-raised: #221f1c;
    --surface-subtle: #26231f;
    --surface-hover: #302c27;
    --surface-glass: rgba(34, 31, 28, 0.82);
    --ink: #dbd5cd;
    --ink-strong: #f5f2ed;
    --muted: #b3aba1;
    --faint: #a1988f;
    --border: rgba(255, 248, 238, 0.085);
    --border-strong: rgba(255, 248, 238, 0.16);
    --accent: #7ab3a7;
    --accent-strong: #9ccdc3;
    --accent-soft: #21302c;
    --accent-glow: rgba(122, 179, 167, 0.18);
    --brand-crust: #e2b170;
    --brand-ink: var(--brand-crust);
    --brand-coral: var(--brand-crust);
    --brand-coral-soft: #382c1e;
    --success: #79bc88;
    --success-soft: #213125;
    --warning: #e4b769;
    --warning-soft: #362c1c;
    --danger: #e88984;
    --danger-soft: #3a2423;
    --code-keyword: #d6a1d2;
    --code-number: #efbb89;
    --code-property: #92b5ed;
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.22);
    --shadow-md: 0 14px 38px rgba(0, 0, 0, 0.32), 0 2px 8px rgba(0, 0, 0, 0.22);
    --shadow-lg: 0 24px 72px rgba(0, 0, 0, 0.5), 0 4px 18px rgba(0, 0, 0, 0.28);
    --scrim: rgba(0, 0, 0, 0.5);
  }
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  width: 100%;
  height: 100%;
  overflow: hidden;
  overscroll-behavior: none;
}

body {
  margin: 0;
  background: var(--canvas);
  color: var(--ink);
  font: 14px/1.55 var(--font-sans);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

button,
input,
select,
textarea {
  color: inherit;
  font: inherit;
}

button,
select {
  -webkit-tap-highlight-color: transparent;
}

button {
  cursor: pointer;
}

button:disabled,
select:disabled,
input:disabled,
textarea:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

button:focus-visible,
input:focus-visible,
select:focus-visible,
textarea:focus-visible,
summary:focus-visible,
a:focus-visible,
[tabindex]:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 72%, transparent);
  outline-offset: 2px;
}

::selection {
  background: color-mix(in srgb, var(--accent) 28%, transparent);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

`;
