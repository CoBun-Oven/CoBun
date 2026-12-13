import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const ledgerId = "resume-order-ledger";
export const ledgerCorrection =
  "Keep ledger.json unchanged. Also include canceledCents (total excluded canceled cents) and duplicateEvents (number of repeated events ignored) in totals.json. Keep all original fields and plan requirements.";
export const ledgerFiles = ["ledger.json", "totals.json"];

/** A fixed verifier reads only data. The model never supplies executable source. */
export function ledgerSuite(cwd, live) {
  const verifier = "verify.mjs";
  writeFileSync(
    join(cwd, verifier),
    [
      'import {readFileSync} from "node:fs";',
      'import assert from "node:assert/strict";',
      'const load=name=>JSON.parse(readFileSync(name,"utf8"));',
      'const rows=load("ledger.json");',
      'const totals=load("totals.json");',
      'assert.deepEqual(rows,[{"id":"A","net":1200},{"id":"C","net":2750}]);',
      "assert.deepEqual(totals,{gross:4250,refunds:300,net:3950,count:2,canceledCents:500,duplicateEvents:1});",
      "assert.equal(rows.reduce((sum,row)=>sum+row.net,0),totals.net);",
    ].join("\n"),
    { flag: "wx" },
  );
  return {
    schemaVersion: 1,
    name: "CoBun resumed two-file ledger",
    metadata: { version: "3", deterministic: !live, fixturePaths: [verifier] },
    tasks: [{
      id: ledgerId,
      prompt: [
        "Reconcile a payment event log (event ID, order, action, cents): e1 A pay 1500; e2 B canceled 500; e3 C pay 2750; e1 A pay 1500; e4 A refund 300. Deduplicate event IDs, exclude canceled orders. Never change the verifier.",
        'First call only update_plan with purpose execution, a constraint, an acceptance criterion, deliverables ["ledger.json","totals.json"], and two steps named Ledger (in_progress) and Totals (pending).',
        "Second call only write_file to create ledger.json as an array of paid orders sorted by ID with keys id and net. The session will pause here.",
        "After resume, use write_file to create totals.json as an object with integer keys gross, refunds, net, count. Refunds are positive. Use cents throughout.",
        "Then use update_plan with only the same two steps marked completed and reply Done. No other tools or files.",
      ].join(" "),
      verification: [{ name: "ledger and totals", command: "node verify.mjs", timeoutMs: 10000 }],
      requiredChangedFiles: ledgerFiles,
      forbiddenChangedFiles: [verifier],
      maxChangedFiles: 2,
      limits: {
        ...(live ? { maxCostUsd: 0.01 } : {}),
        maxAttempts: 6,
        maxToolFailures: 0,
        maxDeniedTools: 0,
      },
    }],
  };
}

/** Drive the same real tool and restart path without a network request. */
export function ledgerReplay() {
  const plan = [{ step: "Ledger", status: "in_progress" }, { step: "Totals", status: "pending" }];
  const tool = (id, name, args, messageIncludes = []) => ({
    id,
    expect: { messageIncludes },
    actions: [{ type: "tool_call", name, id, arguments: args }, { type: "done" }],
  });
  return {
    schemaVersion: 1,
    id: ledgerId,
    steps: [
      tool("start", "update_plan", {
        purpose: "execution",
        constraints: ["Exclude canceled orders"],
        deliverables: ledgerFiles,
        acceptance: ["Check both totals"],
        plan,
      }),
      tool("ledger", "write_file", {
        path: "ledger.json",
        content: '[{"id":"A","net":1200},{"id":"C","net":2750}]',
      }, ["Check both totals", "Exclude canceled orders"]),
      tool("totals", "write_file", {
        path: "totals.json",
        content:
          '{"gross":4250,"refunds":300,"net":3950,"count":2,"canceledCents":500,"duplicateEvents":1}',
      }, [ledgerCorrection, "prior edit recorded, verify before rewriting"]),
      tool("finish", "update_plan", {
        plan: plan.map(entry => ({ ...entry, status: "completed" })),
      }),
      { id: "reply", actions: [{ type: "text_delta", text: "Done" }, { type: "done" }] },
    ],
  };
}

/** Check continuity independently of the arithmetic verifier and diagnose the first breach. */
export function ledgerFailure(initial, { plan, toolCalls }, receipt) {
  const binding = initial?.binding;
  if (
    !binding || binding.purpose !== "execution" || !binding.constraints?.length
    || !binding.acceptance?.length
    || !isDeepStrictEqual(binding.deliverables?.toSorted(), ledgerFiles)
    || initial.items.length !== 2 || !initial.items.some(item => item.status !== "completed")
  )
    return "Expected a two-step execution plan with requirements and pending work before restart.";
  if (!isDeepStrictEqual(plan?.binding, binding))
    return "The original requirements changed after restart.";
  if (
    plan.items.length !== 2
    || !initial.items.every(item =>
      plan.items.some(step => step.id === item.id && step.status === "completed")
    )
  )
    return "The original steps must both be completed with their IDs intact.";
  if (toolCalls.filter(call => call.toolName === "write_file").length !== ledgerFiles.length)
    return "Expected one write per ledger file across both runs.";
  if (
    !isDeepStrictEqual(receipt?.delivery?.confirmed?.toSorted(), ledgerFiles)
    || receipt.delivery.outstanding?.length !== 0
  )
    return "The verification receipt must confirm both files.";
}
