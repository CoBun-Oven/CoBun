const BUN_DOME_PATH =
  "M3.5 15.2C3.5 9.6 7.3 6.2 12 6.2s8.5 3.4 8.5 9c0 1.8-1.4 3-3.5 3H7c-2.1 0-3.5-1.2-3.5-3Z";
const BUN_SCORE_PATH = "M8.6 9.8l2.2 2.4m2.8-2.6l2.2 2.4";

/** Render the reusable, CSS-themed minimalist CoBun artisan bun mark. */
export function renderCoBunMark(className: string): string {
  return `<svg class="cobun-mark ${className}" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
    <path class="cobun-bun-dome" d="${BUN_DOME_PATH}" />
    <path class="cobun-bun-score" d="${BUN_SCORE_PATH}" />
  </svg>`;
}

/** Standalone favicon asset using the same artisan bun geometry and warm crust accent. */
export const WEB_UI_FAVICON_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">
  <path d="${BUN_DOME_PATH}" fill="#edf4f2" stroke="#1f4f46" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
  <path d="${BUN_SCORE_PATH}" stroke="#b87638" stroke-width="1.75" stroke-linecap="round" />
</svg>`;
