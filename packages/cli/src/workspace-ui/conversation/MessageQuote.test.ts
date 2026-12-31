import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { continueQuote, quoteInsertion } from "./MessageQuote.js";

describe("conversation quotes", () => {
  it("keeps both sides of a draft and separates the response from the cited text", () => {
    const draft = "前文后文";
    const change = quoteInsertion(draft, 2, "第一句\r\n\r\n  缩进")!;
    const value = draft.slice(0, 2) + change.insert + draft.slice(2);
    expect(value).toBe("前文\n> 第一句\n>\n>   缩进\n\n后文");
    expect(value.slice(change.cursor)).toBe("后文");
  });
  it("reuses existing breaks and ignores empty selections", () => {
    expect(quoteInsertion("a\n\n\nb", 2, "\nx\n")).toEqual({ insert: "> x", cursor: 7 });
    expect(quoteInsertion("", 0, "  \r\n\n")).toBeUndefined();
    expect(quoteInsertion("", 0, "A")).toEqual({ insert: "> A\n\n", cursor: 5 });
  });
  it("continues explicit quote pastes without changing normal prose or single lines", () => {
    expect(continueQuote("> ", "one\r\n\r\ntwo\n")).toBe("one\n>\n> two\n");
    expect(continueQuote("> ", "one")).toBeUndefined();
    expect(continueQuote("x > ", "one\ntwo")).toBeUndefined();
    expect(continueQuote("", "one\ntwo")).toBeUndefined();
  });
});
