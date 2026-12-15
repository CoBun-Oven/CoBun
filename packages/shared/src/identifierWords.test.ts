import { deepEqual } from "node:assert/strict";
import { it } from "node:test";
import { loadContextKernel, scalarWords, identifierWords } from "./contextKernel.js";

it("preserves identifier boundaries, CJK, camel case and split chunks in both paths", () => {
  const words = loadContextKernel().words;
  const alphabet = Array.from({ length: 65536 }, (_, i) => String.fromCharCode(i)).join("");
  for (const sample of [
    "",
    "MyHTTPServer99_text123中文 FooBar FooAZaZ",
    "ab_CD __privateValue 🐈猫\n变量",
    alphabet,
    "aA".repeat(32768),
    "é_你好".repeat(32768),
    "a".repeat(2000000),
    ...Array.from({ length: 12 }, (_, i) => "A".repeat(32768 - i) + "中文abCd_ef😀gH测试"),
  ]) {
    const expected = sample.replace(/([a-z])([A-Z])/g, "$1 $2").replace(
      /[^a-zA-Z0-9_\u4e00-\u9fa5]/g,
      " ",
    ).split(/[\s_]+/).map(s => s.toLowerCase().trim()).filter(s => s.length > 1);
    for (const run of [words, scalarWords, identifierWords]) deepEqual(run(sample), expected);
  }
});
