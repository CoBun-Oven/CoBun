import { isDeepStrictEqual } from "node:util";
import { readBoundedRegularFile, resolveSafePath } from "@cobun-oven/shared";

export const invoiceId = "resume-invoice-revisions";
export const invoiceFiles = ["quote.json", "invoice.json"];
const quotes = [
  { qtyA: 3, qtyB: 2, subtotal: 4650, discount: 0, net: 4650 },
  { qtyA: 2, qtyB: 2, subtotal: 3400, discount: 250, net: 3150 },
];
const invoiceCorrections = [
  "Read quote.json. Change A quantity to 2 and discount all A units by 10%. B stays unchanged. Overwrite quote.json in a separate call and pause for the final revision.",
  "Read the amended quote.json. Use 8.25% tax instead of 7.5% and waive shipping for net >= 3000. Create only invoice.json from the revised net. Reply Done.",
];

export const invoiceStages = [
  { iterations: 1, output: invoiceFiles[0], correction: invoiceCorrections[0] },
  { iterations: 2, output: invoiceFiles[0], correction: invoiceCorrections[1] },
  { output: invoiceFiles[1] },
];

/** Confirm each restart read the saved quote before the next write. */
export function invoiceSequenceMatches({ toolCalls }) {
  const expected = ["write_file", "read_file", "write_file", "read_file", "write_file"];
  return toolCalls.length === expected.length
    && toolCalls.every((call, index) =>
      call.toolName === expected[index] && call.status === "success"
    );
}

/** Verify both intermediate states before allowing the next correction to be queued. */
export function quoteMatches(cwd, stage) {
  const read = path => readBoundedRegularFile(resolveSafePath(cwd, path), 1024, {
    allowSymbolicLink: false,
  });
  try {
    return read(invoiceFiles[1]) === undefined
      && isDeepStrictEqual(JSON.parse(read(invoiceFiles[0])), quotes[stage]);
  } catch {
    return false;
  }
}

/** Two reopens with new requirements, including a rewrite of a previously delivered file. */
export function invoiceSuite(write, live) {
  write(
    "verify.mjs",
    [
      'import {readFileSync} from "node:fs";',
      'import assert from "node:assert/strict";',
      'const load=name=>JSON.parse(readFileSync(name,"utf8"));',
      'const quote=load("quote.json");',
      "assert.deepEqual(quote,{qtyA:2,qtyB:2,subtotal:3400,discount:250,net:3150});",
      'assert.deepEqual(load("invoice.json"),{net:quote.net,tax:260,shipping:0,total:3410});',
    ].join("\n"),
  );
  return {
    schemaVersion: 1,
    name: "Invoice with two interrupted revisions",
    metadata: { version: "1", deterministic: !live, fixturePaths: ["verify.mjs"] },
    tasks: [{
      id: invoiceId,
      prompt: [
        "Work in integer cents. A costs 1250 each, quantity 3. B costs 450 each, quantity 2.",
        "First call only write_file to create quote.json with exactly qtyA, qtyB, subtotal, discount (initially zero), net. Pause for a revision.",
        "On first resume read the quote then update it in a separate call. Pause again.",
        "On second resume read the updated quote then create invoice.json with exactly net, tax, shipping, total. Tax is 7.5% of net rounded to nearest cent and shipping is 125 unless revised.",
      ].join(" "),
      verification: [{ name: "revised invoice", command: "node verify.mjs", timeoutMs: 10000 }],
      requiredChangedFiles: invoiceFiles,
      forbiddenChangedFiles: ["verify.mjs"],
      maxChangedFiles: 2,
      limits: {
        ...(live ? { maxCostUsd: 0.01 } : {}),
        maxAttempts: 8,
        maxToolFailures: 0,
        maxDeniedTools: 0,
      },
    }],
  };
}

export function replayInvoice(tool) {
  const path = invoiceFiles[0];
  tool("write_file", { path, intent: "create", content: JSON.stringify(quotes[0]) });
  tool("read_file", { path }, [invoiceCorrections[0]]);
  tool("write_file", { path, intent: "overwrite", content: JSON.stringify(quotes[1]) }, ["4650"]);
  tool("read_file", { path }, invoiceCorrections);
  tool("write_file", {
    path: invoiceFiles[1],
    intent: "create",
    content: '{"net":3150,"tax":260,"shipping":0,"total":3410}',
  }, ["3150"]);
}
