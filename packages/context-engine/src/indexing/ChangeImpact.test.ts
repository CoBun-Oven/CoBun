import { it } from "node:test";
import { ok, equal } from "node:assert/strict";
import { changeImpactFor } from "./ChangeImpact.js";
import { SymbolIndexSchema } from "./SymbolIndexSnapshot.js";

function fixture(imports: Record<string, string[]>) {
  return changeImpactFor(
    SymbolIndexSchema.parse({
      indexedAt: "now",
      files: Object.fromEntries(
        Object.entries(imports).map((
          [path, links],
        ) => [path, { mtime: 1, symbols: [], imports: links }]),
      ),
    }),
  );
}
it("follows reverse imports across re-exports and stops at tests and cycles", () => {
  const impact = fixture({
    "lib/cost.mts": ["./index.js"],
    "lib/index.ts": ["./cost.mjs"],
    "cart.ts": ["./lib/index.js"],
    "tests/cart.ts": ["../cart.js"],
  });
  const result = impact("修改 lib/cost.mts", [], () => true);
  ok(result.includes('"lib/cost.mts" <- "lib/index.ts" <- "cart.ts" <- "tests/cart.ts"'));
  equal(result.match(/test: /g)?.length, 1);
  equal(impact("cost.mts", [], file => file !== "lib/index.ts"), "");
});
it("does not invent paths across ambiguous names or through protected files", () => {
  const impact = fixture({
    "src/a.py": [],
    "alt/a.py": [],
    "client.py": ["src.a"],
    "test_client.py": ["client"],
  });
  equal(impact("a.py", [], () => true), "");
  ok(impact("check this", ["src/a.py"], () => true).includes("test_client.py"));
  equal(impact("src/a.py", [], file => file !== "src/a.py"), "");
});

it("resolves exact symbols alongside Chinese requests, preserving policy and ambiguity", () => {
  const def = (name: string) => ({ mtime: 1, symbols: [{ type: "function", name, line: 41 }] });
  const resolve = changeImpactFor(SymbolIndexSchema.parse({
    indexedAt: "now",
    files: {
      "src/price.ts": { ...def("computePrice"), imports: ["./units.js"] },
      "src/units.ts": def("convert"),
      "other.ts": def("convert"),
      "src/quote.test.ts": { mtime: 1, symbols: [], imports: ["./price.js"] },
    },
  }));
  const result = resolve("请修复computePrice的计算", [], () => true);
  ok(result.includes('computePrice in "src/price.ts":41'));
  ok(result.includes('dependency: "src/units.ts" <- "src/price.ts"'));
  ok(result.includes('test: "src/price.ts" <- "src/quote.test.ts"'));
  equal(resolve("convert", [], () => true), "");
  equal(resolve("computePrice", [], p => !p.endsWith("price.ts")), "");
  equal(resolve("computePrice", [], p => !p.endsWith("units.ts")).includes("units.ts"), false);
});

it("keeps a production caller even when several tests import a common helper", () => {
  const resolve = fixture({
    "math.ts": [],
    "1.test.ts": ["./math"],
    "2.test.ts": ["./math"],
    "3.test.ts": ["./math"],
    "4.test.ts": ["./math"],
    "invoice.ts": ["./math"],
  });
  const result = resolve("math.ts", [], () => true);
  equal(result.match(/test: /g)?.length, 3);
  ok(result.includes("invoice.ts"));
});

it("distinguishes convention-based test hints from imports and respects visibility", () => {
  const impact = fixture({
    "packages/a/src/cart.ts": [],
    "packages/b/tests/cart.ts": [],
    "packages/a/tests/cart.spec.ts": [],
    "packages/a/src/cart.test.ts": ["./cart"],
    "packages/a/src/cart.test.py": [],
  });
  const answer = impact("packages/a/src/cart.ts", [], file => !file.includes("hidden"));
  ok(answer.includes('test: "packages/a/src/cart.ts" <- "packages/a/src/cart.test.ts"'));
  ok(
    answer.includes(
      'test candidate (name only): "packages/a/src/cart.ts" ~ "packages/a/tests/cart.spec.ts"',
    ),
  );
  ok(!answer.includes("packages/b/") && !answer.includes(".py"));
  ok(!impact("packages/a/src/cart.ts", [], file => !file.includes("spec")).includes("candidate"));
});
