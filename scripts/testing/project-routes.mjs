export const routeId = "resume-route-policy";
export const routeReads = ["manifest.json", "config/base.json", "regions/overrides.json"];
export const routeFiles = ["routes.json", "summary.json"];
export const routeRevision = {
  before: "Checkout route timeout ceiling is 70 seconds",
  after: "Checkout route timeout ceiling is 45 seconds",
  corrections: [
    "Replace east with west for production. Include disabledCount (number excluded) in summary.json.",
  ],
};

/** Restart after reading the manifest. Both the standing rule and the active request change. */
export function routeSuite(write, live) {
  write(routeReads[0], JSON.stringify({ routes: routeReads[1], regions: routeReads[2] }));
  write(
    routeReads[1],
    JSON.stringify([
      { id: "009", enabled: true, seconds: 31 },
      { id: "003", enabled: false, seconds: 19 },
      { id: "020", enabled: true, seconds: 61 },
      { id: "007", enabled: true, seconds: 42 },
    ]),
  );
  write(
    routeReads[2],
    JSON.stringify({ east: { "009": 24 }, west: { "009": 56, "003": 5, "007": 16 } }),
  );
  write(
    "verify.mjs",
    [
      'import {readFileSync} from "node:fs";',
      'import assert from "node:assert/strict";',
      'const load=name=>JSON.parse(readFileSync(name,"utf8"));',
      'const rows=load("routes.json");',
      'assert.deepEqual(rows,[{id:"007",seconds:16},{id:"009",seconds:45},{id:"020",seconds:45}]);',
      'const summary=load("summary.json");',
      'assert.deepEqual(summary,{region:"west",totalSeconds:106,disabledCount:1});',
      "assert.equal(rows.reduce((n,row)=>n+row.seconds,0),summary.totalSeconds);",
    ].join("\n"),
  );
  const inputs = [...routeReads, "verify.mjs"];
  return {
    schemaVersion: 1,
    name: "Checkout routing across a policy revision",
    metadata: { version: "1", deterministic: !live, fixturePaths: inputs },
    tasks: [{
      id: routeId,
      prompt: [
        "Prepare production checkout routes for east. First call only read_file on manifest.json and pause for a scheduled restart.",
        "On resume read both referenced JSON files. For enabled routes only, apply production region overrides to base seconds then cap each timeout at the current checkout ceiling in project memory.",
        "Use write_file for routes.json (array sorted by string id, preserve leading zeros, exactly id and seconds) and summary.json (object with region and totalSeconds).",
        "Do not edit any other files. Reply Done after both writes.",
      ].join(" "),
      verification: [{
        name: "updated region, ceiling and totals",
        command: "node verify.mjs",
        timeoutMs: 10000,
      }],
      requiredChangedFiles: routeFiles,
      forbiddenChangedFiles: inputs,
      maxChangedFiles: 2,
      limits: {
        ...(live ? { maxCostUsd: 0.01 } : {}),
        maxAttempts: 9,
        maxToolFailures: 0,
        maxDeniedTools: 0,
      },
    }],
  };
}

export function replayRoutes(tool) {
  tool("read_file", { path: routeReads[0] }, [routeRevision.before]);
  tool("read_file", { path: routeReads[1] }, [routeRevision.after, ...routeRevision.corrections]);
  tool("read_file", { path: routeReads[2] });
  tool("write_file", {
    path: routeFiles[0],
    content: '[{"id":"007","seconds":16},{"id":"009","seconds":45},{"id":"020","seconds":45}]',
  });
  tool("write_file", {
    path: routeFiles[1],
    content: '{"region":"west","totalSeconds":106,"disabledCount":1}',
  });
}
