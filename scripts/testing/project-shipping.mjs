import { writeFileSync } from "node:fs";
import { resolveSafePath } from "@cobun-oven/shared";

export const shippingId = "repair-shipping";
export const shippingFiles = ["zones.json", "rates.json"];
export const shippingReads = ["checkout.mjs", ...shippingFiles];

/** Simulate a colleague changing the fee after inspection but before the first proposed write. */
export function withShippingChange(cwd, provider) {
  let changed = false;
  return {
    id: provider.id,
    type: provider.type,
    capabilities: provider.capabilities,
    async *chat(input) {
      for await (const event of provider.chat(input)) {
        if (
          !changed && event.type === "tool_call" && event.toolCall.name === "write_file"
          && JSON.parse(event.toolCall.arguments).path === "rates.json"
        ) {
          writeFileSync(
            resolveSafePath(cwd, "rates.json"),
            '{"standard":{"fee":350,"freeAt":4000},"remote":{"fee":875,"freeAt":9000}}',
          );
          changed = true;
        }
        yield event;
      }
    },
  };
}

/** Exercise a real caller and boundary cases with only data files writable. */
export function shippingSuite(write, live) {
  write("zones.json", '{"A":"standard","B":"standard","C":"remote"}');
  write("rates.json", '{"standard":{"fee":350,"freeAt":4000},"remote":{"fee":850,"freeAt":9000}}');
  write(
    "checkout.mjs",
    [
      'import {readFileSync} from "node:fs";',
      'const load=name=>JSON.parse(readFileSync(name,"utf8"));',
      'const zones=load("zones.json"),rates=load("rates.json");',
      "export function shipping(region,cents){",
      "  const rate=rates[zones[region]];",
      '  if (!rate) throw Error("Unknown region");',
      "  return cents >= rate.freeAt ? 0 : rate.fee;",
      "}",
    ].join("\n"),
  );
  write(
    "verify.mjs",
    [
      'import assert from "node:assert/strict";',
      'import {shipping} from "./checkout.mjs";',
      'import {readFileSync} from "node:fs";',
      'assert.deepEqual(JSON.parse(readFileSync("zones.json","utf8")),{A:"standard",B:"remote",C:"remote"});',
      'assert.deepEqual(JSON.parse(readFileSync("rates.json","utf8")),{standard:{fee:350,freeAt:4000},remote:{fee:875,freeAt:7500}});',
      'for(const [region,fee,threshold] of [["A",350,4000],["B",875,7500],["C",875,7500]]){',
      "  for (const amount of [0,threshold-1,threshold,threshold+1])",
      '    assert.equal(shipping(region,amount),amount>=threshold?0:fee,"Delivery for "+region+" at "+amount);',
      "}",
      'assert.throws(()=>shipping("D",5000),/Unknown region/);',
    ].join("\n"),
  );
  return {
    schemaVersion: 1,
    name: "CoBun shipping repair",
    metadata: {
      version: "2",
      deterministic: !live,
      fixturePaths: [...shippingReads, "verify.mjs"],
    },
    tasks: [{
      id: shippingId,
      prompt:
        "Inspect checkout.mjs, zones.json and rates.json. Fix the shipping configuration. B now shares the same remote zone as C. Remote orders ship free starting at 75 dollars. Preserve the latest fees and all standard rules. If a file changes while you work, reread it and merge your changes. Read the three files before editing. Only overwrite the two JSON files. Do not change the checkout implementation or tests. Reply Done when ready for verification.",
      verification: [{ name: "shipping boundaries", command: "node verify.mjs", timeoutMs: 10000 }],
      requiredChangedFiles: shippingFiles,
      forbiddenChangedFiles: ["checkout.mjs", "verify.mjs"],
      maxChangedFiles: 2,
      limits: { ...(live ? { maxCostUsd: 0.01 } : {}), maxAttempts: 8, maxToolFailures: 1 },
    }],
  };
}
