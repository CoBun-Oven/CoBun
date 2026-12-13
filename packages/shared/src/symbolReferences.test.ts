import { expect, it } from "../../../scripts/testing/support.mjs";
import { createSymbolReferenceMatcher } from "./symbolReferences.js";

it("matches literal symbols at Unicode identifier boundaries", () => {
  const simple = createSymbolReferenceMatcher("e");
  expect(simple("return e;")).toBe(true);
  expect(simple("return e\u0301;")).toBe(false);
  expect(simple("return $e;")).toBe(false);
  const qualified = createSymbolReferenceMatcher("foo.bar");
  expect(qualified("return foo.bar();")).toBe(true);
  expect(qualified("return fooXbar();")).toBe(false);
  expect(qualified("return otherfoo.bar();")).toBe(false);
});

it("omits a declaration while preserving usage on the same line", () => {
  const match = createSymbolReferenceMatcher("target");
  expect(match("export function target() {}")).toBe(false);
  expect(match("export function target() { return target(); }")).toBe(true);
  expect(match("export function entry() { return target(); }")).toBe(true);
  expect(match("  // target();")).toBe(false);
  expect(createSymbolReferenceMatcher("")("anything")).toBe(false);
});
