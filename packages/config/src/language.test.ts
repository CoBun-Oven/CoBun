import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { getCoBunLanguageTag, localizeCoBun, parseCoBunLanguage } from "./language.js";

describe("CoBun language helpers", () => {
  it("normalizes supported language aliases", () => {
    expect(parseCoBunLanguage("English")).toBe("en");
    expect(parseCoBunLanguage("zh-CN")).toBe("zh");
    expect(parseCoBunLanguage("简体中文")).toBe("zh");
    expect(parseCoBunLanguage("zh-Hant")).toBe("zh-TW");
    expect(parseCoBunLanguage("繁體中文")).toBe("zh-TW");
    expect(parseCoBunLanguage("unknown")).toBeUndefined();
  });

  it("uses standards-based browser language tags and explicit copy", () => {
    expect(getCoBunLanguageTag("zh")).toBe("zh-CN");
    expect(getCoBunLanguageTag("zh-TW")).toBe("zh-TW");
    expect(localizeCoBun("zh-TW", "A", "甲", "乙")).toBe("乙");
  });
});
