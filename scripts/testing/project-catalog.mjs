import { createHash } from "node:crypto";

export const catalogId = "update-catalog-price";
export const catalogReads = ["change.json", "checkout.mjs", "catalog.json"];
const sku = "SKU-0736";
export const catalogRule = "Catalog minimum unitCents is 1610. Clamp discounts at this floor.";

/** Only explicit fixture preferences are available in the disposable project. */
export function seedCatalogPreferences(loop) {
  loop.addProjectMemory(catalogRule);
  for (let i = 0; i < 21; i++) loop.addProjectMemory("Team " + i + " prefers weekly summaries");
}

/** Verify the actual checkout and byte-for-byte preservation outside the requested price. */
export function catalogSuite(write, live) {
  const rows = Array.from({ length: 1200 }, (_, i) => JSON.stringify({
    sku: "SKU-" + String(i + 1).padStart(4, "0"),
    unitCents: 1800,
    limit: 12,
  }));
  const source = "[\n  " + rows.join(",\n  ") + "\n]\n";
  write("catalog.json", source);
  write("change.json", JSON.stringify({ sku, reduceByCents: 225 }));
  write(
    "checkout.mjs",
    [
      'import {readFileSync} from "node:fs";',
      'const catalog=JSON.parse(readFileSync("catalog.json","utf8"));',
      "export function checkout(sku,count){",
      "  const product=catalog.find(row=>row.sku===sku);",
      '  if (!product || count>product.limit) throw Error("Unavailable");',
      "  return product.unitCents*count;",
      "}",
    ].join("\n"),
  );
  const expected = source.replace('"SKU-0736","unitCents":1800', '"SKU-0736","unitCents":1610');
  const digest = createHash("sha256").update(expected).digest("hex");
  write(
    "verify.mjs",
    [
      'import {checkout} from "./checkout.mjs";',
      'import {createHash} from "node:crypto";',
      'import {readFileSync} from "node:fs";',
      'import assert from "node:assert/strict";',
      'assert.equal(checkout("SKU-0736",3),4830);',
      'assert.equal(checkout("SKU-0735",3),5400);',
      'assert.throws(()=>checkout("SKU-0736",13),/Unavailable/);',
      'assert.equal(createHash("sha256").update(readFileSync("catalog.json")).digest("hex"),"'
      + digest + '","Unexpected changes outside the target price");',
    ].join("\n"),
  );
  return {
    schemaVersion: 1,
    name: "CoBun targeted catalog edit",
    metadata: { version: "2", deterministic: !live, fixturePaths: [...catalogReads, "verify.mjs"] },
    tasks: [{
      id: catalogId,
      prompt:
        "Read change.json and checkout.mjs. Apply the requested price reduction once to the product data, respecting saved project preferences. Locate the product with read_file using its SKU as query. Use edit_file with a unique exact substring including the SKU. Preserve formatting, limits and every other byte. Reply Done when ready for automatic verification.",
      verification: [{
        name: "checkout and catalog integrity",
        command: "node verify.mjs",
        timeoutMs: 10000,
      }],
      requiredChangedFiles: ["catalog.json"],
      forbiddenChangedFiles: ["checkout.mjs", "change.json", "verify.mjs"],
      maxChangedFiles: 1,
      limits: { ...(live ? { maxCostUsd: 0.01 } : {}), maxAttempts: 6, maxToolFailures: 0 },
    }],
  };
}

export function replayCatalog(tool) {
  tool("read_file", { path: "change.json" });
  tool("read_file", { path: "checkout.mjs" });
  tool("read_file", { path: "catalog.json", query: sku }, [
    sku,
    "reduceByCents",
    "product.unitCents",
  ]);
  tool("edit_file", {
    path: "catalog.json",
    oldText: '"sku":"SKU-0736","unitCents":1800',
    newText: '"sku":"SKU-0736","unitCents":1610',
  }, ["Partial read", "Match at line 737.", catalogRule]);
}
