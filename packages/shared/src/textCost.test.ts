import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { loadContextKernel, scalarCost } from "./contextKernel.js";
import {
  estimateTokenCount,
  fitJsonString,
  jsonTokenWeight,
  truncateTextToTokenBudget,
} from "./tokens.js";

function reference(text: string): number {
  let total = 0;
  for (const character of text) total += character.charCodeAt(0) < 128 ? 5 : 16;
  return total;
}

describe("context cost", () => {
  it("matches the independent scalar and JSON references across every UTF-16 unit and block edge", () => {
    const kernel = loadContextKernel().cost;
    const alphabet = Array.from({ length: 65536 }, (_, i) => String.fromCharCode(i)).join("");
    for (const text of [
      alphabet,
      "a".repeat(32767) + "🪴".repeat(32770),
      "🤖".repeat(32768),
      ...Array.from(
        { length: 24 },
        (_, i) => "a".repeat(i) + '😀𐀀\ud800\udfff\ud800\ud800a\udfff🪴\u0001\n\\"',
      ),
    ]) {
      for (const json of [false, true]) {
        const expected = reference(json ? JSON.stringify(text).slice(1, -1) : text);
        const surrounded = "ignored" + text + "ignored";
        for (const run of [kernel, scalarCost])
          expect(run(surrounded, 7, 7 + text.length, json)).toBe(expected);
      }
    }
  });

  it("projects nested escaped values without rounding each string independently", () => {
    const value = {
      name: "\u0000".repeat(512),
      parts: [true, null, undefined, "中😀\n".repeat(40000), { extra: "\ud800".repeat(513) }],
    };
    expect(jsonTokenWeight(value)).toBe(reference(JSON.stringify(value)));
  });

  it("keeps both ends intact under tight budgets and never cuts through an emoji", () => {
    for (const s of ["😀".repeat(6000), ('🌏条\n\u0001\\"').repeat(1500), "ASCII".repeat(8000)]) {
      for (const n of [1, 2, 3, 5, 13, 14, 15, 46, 104, 208, 710, 5000, 25000]) {
        const plain = truncateTextToTokenBudget(s, n);
        const field = fitJsonString(s, n);
        expect(plain).not.toMatch(/[\uD800-\uDFFF]/u);
        expect(field).not.toMatch(/[\uD800-\uDFFF]/u);
        expect(reference(plain)).toBeLessThanOrEqual(n * 16);
        expect(reference(JSON.stringify(field))).toBeLessThanOrEqual(n * 16);
        if (estimateTokenCount(s) <= n) expect(plain).toBe(s);
        if (reference(JSON.stringify(s)) <= n * 16) expect(field).toBe(s);
      }
    }
    expect(truncateTextToTokenBudget("abc".repeat(20), 1, "😀😀")).not.toMatch(/[\uD800-\uDFFF]/u);
  });
});
