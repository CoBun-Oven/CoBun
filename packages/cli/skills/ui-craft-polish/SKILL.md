---
name: ui-craft-polish
description: Audit, design, and polish web frontends, pages, components, layouts, typography, dark mode, motion, and Safari/WebKit rendering. Use for 界面精修、前端美化、视觉走查、UI polish、responsive layout、dark mode parity、accessibility、CSS alignment、or browser visual verification.
---

# UI Craft & Visual Polish

Refine web interfaces with restrained hierarchy, tactile alignment, and verified real-browser rendering.

## Workflow

1. **Inspect existing design tokens first**: Read the project's CSS variables, spacing scale, radii, font stack, and theme toggle mechanism before writing styles. Extend the host system rather than inventing an isolated aesthetic.
2. **Map every interactive state**: Cover default, hover, active/press, keyboard `focus-visible`, loading, empty, disabled, error, and narrow-viewport states before finalizing markup or CSS.
3. **Apply micro-detail discipline**: Read [references/visual-red-lines.md](references/visual-red-lines.md) via `skill://ui-craft-polish/references/visual-red-lines.md` and check every item against the target component.
4. **Harden Safari / WebKit & responsive behavior**:
   - Test both Light and Dark schemes (`prefers-color-scheme` and explicit theme attributes).
   - Verify Desktop (`1280px+`), Tablet (`768px`), and Mobile (`390px`) widths with zero horizontal overflow (`scrollWidth <= clientWidth`).
   - Respect `prefers-reduced-motion: reduce` for transform and spring transitions.
5. **Verify in a rendered viewport**: Whenever a local dev server or CoBun Browser workbench is available, inspect the live rendered page and console diagnostics instead of claiming visual completion from source code alone.

## Output Standard

- Keep primary content visually dominant and secondary tools quiet until hovered or focused.
- Use a disciplined 3-tier font-weight hierarchy (`400` body, `500` interactive controls, `600` headings) and concentric border radii.
- Prefer subtle surface tint shifts and gentle scale feedback over heavy drop shadows or thick accent borders.
