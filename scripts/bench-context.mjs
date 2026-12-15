// Run with node scripts/bench-context.mjs. Compare identical inputs, including host copies.
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
import {
  loadContextKernel,
  scalarCost,
  identifierWords,
  scalarWords,
} from "../packages/shared/src/contextKernel.ts";

const kernel = loadContextKernel().cost;
const lengths = [512, 32768, 1048576];
const samples = {
  code: 'const path = "test";\n',
  chinese: "输入一段中文测试用例",
  mixed: 'function example() {console.log("hello, 世界😀")};\n',
  emoji: "👩🏾‍💻💫\t🥂",
};

function measure(fn, text, json, runs, expected) {
  let sum = 0;
  const start = performance.now();
  for (let i = 0; i < runs; i++) sum += fn(text, 0, text.length, json);
  const elapsed = performance.now() - start;
  assert.equal(sum, expected * runs);
  return elapsed * 1000 / runs;
}

function median(values) {
  return Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2));
}

const results = [];
for (const [name, seed] of Object.entries(samples)) {
  for (const units of lengths) {
    const text = seed.repeat(Math.ceil(units / seed.length)).slice(0, units);
    for (const json of [false, true]) {
      const expected = scalarCost(text, 0, units, json);
      const runs = Math.ceil(262144 / units);
      const timings = [[], []];
      for (let i = 0; i < 12; i++) {
        for (const slot of [i % 2, 1 - i % 2]) {
          const us = measure(slot ? kernel : scalarCost, text, json, runs, expected);
          if (i >= 3) timings[slot].push(us);
        }
      }
      results.push({ name, units, json, scalarUs: median(timings[0]), wasmUs: median(timings[1]) });
    }
  }
}
const lexical = [];
for (const name of ["mixed", "chinese", "code"]) {
  const seed = samples[name];
  for (const units of lengths) {
    const text = seed.repeat(Math.ceil(units / seed.length)).slice(0, units);
    const runs = Math.ceil(262144 / units);
    const reference = scalarWords(text);
    assert.deepEqual(identifierWords(text), reference);
    const timings = [[], []];
    for (let i = 0; i < 12; i++) {
      for (const slot of [i % 2, 1 - i % 2]) {
        const split = slot ? identifierWords : scalarWords;
        const us = measure(() => split(text).length, text, false, runs, reference.length);
        if (i >= 3) timings[slot].push(us);
      }
    }
    lexical.push({ name, units, scalarUs: median(timings[0]), selectedUs: median(timings[1]) });
  }
}
console.log(
  JSON.stringify(
    { node: process.version, arch: process.arch, platform: process.platform, results, lexical },
    null,
    2,
  ),
);
