# Visual Craft Red Lines & Checklist

## Typography & CJK Wrapping

- Never apply `text-wrap: pretty` or `text-wrap: balance` to Chinese (`zh`, `zh-TW`) headings or paragraphs; WebKit breaks lines prematurely.
- Keep `tabular-nums` (`font-variant-numeric: tabular-nums`) on counters, badges, timestamps, and progress percentages so layout never jitters.
- Keep code blocks on `white-space: pre; overflow-x: auto` with controls in a dedicated header bar rather than floating over text.

## Surfaces, Borders & Controls

- Align inline inputs, pills, and icon buttons to a shared optical height and baseline.
- Avoid double-outlined pill-in-pill nesting, thick left accent stripes, and stray decorative status dots.
- Suppress pointer click focus rings while preserving clear `:focus-visible` outlines for keyboard navigation.
- Hide scrollbars cleanly inside rounded scroll containers (`scrollbar-width: none` and `::-webkit-scrollbar`) while keeping wheel/trackpad/touch scrolling smooth and `overscroll-behavior: contain`.

## Accessibility & Safety

- Render untrusted or user-supplied strings with `textContent` rather than raw HTML interpolation.
- Give every icon-only button an explicit `aria-label` (and matching `title` tooltip where appropriate).
- Ensure custom popovers, sheets, and dialogs handle `Escape` (respecting IME composition `isComposing`), trap or restore focus cleanly, and never clip at narrow viewports.
