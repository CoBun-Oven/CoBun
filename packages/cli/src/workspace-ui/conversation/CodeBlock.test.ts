import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { createCodeHighlighter } from "./CodeBlock.js";

describe("conversation code highlighting", () => {
  const highlighter = createCodeHighlighter();
  function scan(language: string, code: string) {
    const tokens: [string, string][] = [];
    highlighter(language)(code, (value, kind) => tokens.push([value, kind]));
    expect(tokens.map(([value]) => value).join("")).toBe(code);
    return tokens.filter(([, kind]) => kind);
  }
  it("matches the selected language without inheriting keys from Object", () => {
    expect(scan("constructor", "return data")).toEqual([]);
    expect(scan("ts", "const val = build(0x88); // demo")).toEqual([
      ["const", "keyword"],
      ["build", "function"],
      ["0x88", "number"],
      ["// demo", "comment"],
    ]);
    expect(scan("sql", "SELECT TRUE -- count")).toEqual([
      ["SELECT", "keyword"],
      ["-- count", "comment"],
    ]);
    expect(scan("json", '{"name": "CoBun"}')).toEqual([
      ['"name"', "property"],
      ['"CoBun"', "string"],
    ]);
  });
  it("retains block comments across rows but not between blocks", () => {
    const highlight = highlighter("js");
    const tokens: string[] = [];
    highlight("/* first", (_, kind) => tokens.push(kind));
    highlight("second */return", (_, kind) => tokens.push(kind));
    expect(tokens).toEqual(["comment", "comment", "keyword"]);
    expect(scan("js", "return")).toEqual([["return", "keyword"]]);
  });
  it("keeps minified text intact without creating thousands of tokens", () => {
    expect(scan("javascript", "const x = 1;".repeat(4000))).toEqual([]);
  });
});
