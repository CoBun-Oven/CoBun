import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
  expandTerminalTabs,
  getCursorPositionInWrappedInput,
  getStringWidth,
  nextGraphemeIndex,
  previousGraphemeIndex,
  sanitizeTerminalText,
  stripAnsiCodes,
  truncatePathToWidth,
  truncatePlainToWidth,
  truncateToWidth,
  wrapAnsiLine,
  wrapInputText,
} from "./TerminalText.js";

describe("TerminalText", () => {
  it("measures and truncates mixed-width text", () => {
    expect(getStringWidth("A界🙂")).toBe(5);
    expect(getStringWidth("\x1b[31mA界\x1b[0m")).toBe(3);
    expect(truncateToWidth("A界B", 3)).toBe("A界");
    expect(getStringWidth("e\u0301👨‍👩‍👧‍👦")).toBe(3);
    expect(truncateToWidth("e\u0301👨‍👩‍👧‍👦Z", 3)).toBe("e\u0301👨‍👩‍👧‍👦");
  });

  it("keeps tabs and newlines while removing terminal controls from external text", () => {
    expect(sanitizeTerminalText("\x1b[31m甲\x1b[0m\x07\t乙\r\n🙂")).toBe("甲\t乙\n🙂");
    expect(sanitizeTerminalText("partial\x1b[") + sanitizeTerminalText("another chunk")).not
      .toContain("\x1b");
  });

  it("wraps colored lines without losing their visible content", () => {
    const wrapped = wrapAnsiLine("\x1b[31mAB界C\x1b[0m", 3);
    expect(wrapped.map(stripAnsiCodes)).toEqual(["AB", "界C"]);
  });

  it("measures and wraps terminal hyperlinks as visible text", () => {
    const open = "\x1b]8;;http://127.0.0.1/#token=secret\x07";
    const close = "\x1b]8;;\x07";
    const linked = `${open}abcdef${close}`;

    expect(stripAnsiCodes(linked)).toBe("abcdef");
    expect(getStringWidth(linked)).toBe(6);
    const wrapped = wrapAnsiLine(linked, 3);
    expect(wrapped.map(stripAnsiCodes)).toEqual(["abc", "def"]);
    expect(wrapped.every((line) => line.includes(open))).toBe(true);
    expect(wrapped.every((line) => line.endsWith(close))).toBe(true);
  });

  it("tracks UTF-16 offsets when wrapping input", () => {
    const wrapped = wrapInputText("A🙂界", 3);
    expect(wrapped).toEqual([
      { text: "A🙂", start: 0, end: 3 },
      { text: "界", start: 3, end: 4 },
    ]);
    expect(getCursorPositionInWrappedInput(wrapped, 3)).toEqual({
      lineIndex: 0,
      xOffset: 3,
    });
  });

  it("never splits combining marks or joined emoji while wrapping input", () => {
    const family = "👨‍👩‍👧‍👦";
    expect(wrapInputText(`e\u0301${family}Z`, 2)).toEqual([
      { text: "e\u0301", start: 0, end: 2 },
      { text: family, start: 2, end: 13 },
      { text: "Z", start: 13, end: 14 },
    ]);
  });

  it("strips decoration before adding a bounded ellipsis", () => {
    expect(truncatePlainToWidth("\x1b[31mabcdef\x1b[0m", 5)).toBe("ab...");
  });

  it("keeps workspace paths on one line using terminal display width", () => {
    const path = "C:/Users/Jiehu Wang/Desktop/数模/暑期集训/reproduce/code";
    const truncated = truncatePathToWidth(path, 28);

    expect(truncated).toBe("…/暑期集训/reproduce/code");
    expect(getStringWidth(truncated)).toBeLessThanOrEqual(28);
    expect(truncatePathToWidth("C:/very-long-filename.ts", 10)).toBe(
      "…lename.ts",
    );
    expect(getStringWidth(truncatePathToWidth("a/123456789", 10))).toBe(10);
  });

  it("keeps literal tab offsets while measuring their rendered width", () => {
    const wrapped = wrapInputText("x\t界", 6);
    expect(wrapped.map((line) => expandTerminalTabs(line.text))).toEqual(["x    ", "界"]);
    expect(getCursorPositionInWrappedInput(wrapped, 2)).toEqual({ lineIndex: 0, xOffset: 5 });
    expect(wrapAnsiLine("x\t界", 6)).toEqual(["x    ", "界"]);
  });

  it("moves the cursor over complete combining, flag and joined emoji clusters", () => {
    const text = "e\u0301🇨🇳👨‍👩‍👧‍👦";
    expect(nextGraphemeIndex(text, 0)).toBe(2);
    expect(nextGraphemeIndex(text, 2)).toBe(6);
    expect(previousGraphemeIndex(text, text.length)).toBe(6);
    expect(previousGraphemeIndex(text, 0)).toBe(0);
    expect(getStringWidth("🇨🇳♥️")).toBe(4);
  });
});
