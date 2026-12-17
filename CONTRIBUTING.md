# Contributing to CoBun

## Development setup

Use Node.js 24 or newer and the pnpm version declared in `package.json`.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm verify
```

For daily UI checks, run `pnpm exec playwright install webkit` once, then
`pnpm test:webui:e2e`. This runs headless WebKit on every platform. On macOS,
`pnpm test:desktop-controls` also checks native toolbar placement, title bar
dragging and the sidebar overlay without taking keyboard focus.

Before publication, run `pnpm test:webui:safari` separately on a Mac with
**Allow Remote Automation** enabled in Safari. Prefer a dedicated remote Mac.
The release workflow runs this check separately from `pnpm verify:release`.
For preview screenshots, pass the URL printed by `pnpm webui:preview` to
`pnpm webui:shots <preview-url> [outDir]`. The screenshot command uses headless
WebKit unless you explicitly select Safari with `COBUN_SHOTS_BROWSER=safari`.

Read `AGENTS.md` before changing the runtime. The file documents CoBun's type,
security, UX, workspace-isolation, and verification requirements. The
maintainer map in `docs/MAINTAINER_GUIDE.md` identifies the main ownership
boundaries and focused test commands.

## Change requirements

- Add or update Node.js test coverage for new behavior and failure paths.
- Validate external input with Zod and preserve workspace path boundaries.
- Never commit credentials, real provider responses containing private data,
  generated `.cobun` state, or customer diagnostic bundles.
- Keep constructors side-effect free and route long-running status through the
  centralized event system.
- Run `pnpm verify` before submitting a change. Release-facing changes must also
  pass `pnpm verify:release`.

Security reports must follow `SECURITY.md`, not the public issue tracker.

## Contribution licensing

CoBun is licensed under the Apache License 2.0. Unless you explicitly state
otherwise, contributions intentionally submitted for inclusion in CoBun are
provided under the same license, as described in Section 5 of [LICENSE](LICENSE).
