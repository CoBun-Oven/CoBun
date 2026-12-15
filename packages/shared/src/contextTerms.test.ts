import { expect, it } from "../../../scripts/testing/support.mjs";
import { contextTerms } from "./contextTerms.js";

it("matches identifier boundaries and whole Han code points without duplicate weights", () => {
  expect([...contextTerms("HTTPServer httpServer 侧栏置顶 𠮷野家")]).toEqual([
    "http",
    "server",
    "侧栏",
    "栏置",
    "置顶",
    "𠮷野",
    "野家",
  ]);
});
