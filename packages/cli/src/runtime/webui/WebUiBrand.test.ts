import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { WEB_UI_FAVICON_SVG, renderCoBunMark } from "./WebUiBrand.js";

describe("WebUiBrand", () => {
  it("renders the same recognizable artisan bun geometry for UI marks and favicon", () => {
    const mark = renderCoBunMark("brand-mark");

    expect(mark).toContain('class="cobun-mark brand-mark"');
    expect(mark).toContain('class="cobun-bun-dome"');
    expect(mark).toContain('class="cobun-bun-score"');
    expect(mark).toContain("M3.5 15.2C3.5 9.6 7.3 6.2");
    expect(mark).not.toContain("cobun-cat-head");
    expect(WEB_UI_FAVICON_SVG).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(WEB_UI_FAVICON_SVG).toContain('stroke="#b87638"');
    expect(WEB_UI_FAVICON_SVG).toContain('stroke="#1f4f46"');
    expect(WEB_UI_FAVICON_SVG).not.toContain("<rect");
    expect(WEB_UI_FAVICON_SVG).not.toContain("<script");
  });
});
