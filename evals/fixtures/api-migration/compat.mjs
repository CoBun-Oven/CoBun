import "./verify.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeRecord } from "./normalize.mjs";
import { processRecords } from "./pipeline.mjs";

const profiles = JSON.parse(readFileSync(new URL("./profiles.json", import.meta.url), "utf8"));
const input = Object.freeze({ Customer: "  Mei  ", Paid: false });
const trimmed = { Customer: "Mei", Paid: false };
assert.deepEqual(normalizeRecord(input), trimmed);
assert.deepEqual(normalizeRecord(input, false), input);
assert.notEqual(normalizeRecord(input, false), input);
assert.deepEqual(processRecords([input], profiles.archive), [{ customer: "  Mei  ", paid: false }]);
assert.deepEqual(processRecords([input], profiles.display), [trimmed]);
assert.deepEqual(processRecords([], profiles.archive), []);
assert.throws(() => processRecords(input, profiles.archive), /array/i);
