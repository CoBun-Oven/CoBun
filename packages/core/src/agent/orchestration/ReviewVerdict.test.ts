import { it } from "node:test";
import { equal, match, doesNotMatch } from "node:assert/strict";
import { parseReviewVerdict, repairFeedback } from "./ReviewVerdict.js";
it("accepts one bounded verdict and refuses ambiguous or nested approvals", () => {
  const approved = JSON.stringify({ verdict: "approved" });
  equal(parseReviewVerdict(approved).verdict, "approved");
  equal(parseReviewVerdict("```json\n" + approved + "\n```").verdict, "approved");
  for (const text of [
    "}",
    approved + approved,
    "quoted example: " + approved,
    " ".repeat(32001) + approved,
    JSON.stringify({ example: JSON.parse(approved) }),
  ])
    equal(parseReviewVerdict(text).verdict, "rejected");
});
it("requires evidence before treating a high severity finding as fixed", () => {
  const issue = {
    severity: "P0",
    title: "failure",
    file: "a",
    evidence: " ",
    impact: "loss",
    remediation: "fix",
    disposition: "fixed",
  };
  const verdict = () =>
    parseReviewVerdict(JSON.stringify({ verdict: "approved", findings: [issue] })).verdict;
  equal(verdict(), "rejected");
  issue.evidence = "tested";
  equal(verdict(), "approved");
  issue.disposition = "open";
  equal(verdict(), "rejected");
});

it("carries actionable blocking evidence through a blank reviewer summary", () => {
  const finding = {
    id: "order",
    severity: "P1" as const,
    title: "Double payment",
    file: "ledger.ts",
    line: 24,
    evidence: "duplicates",
    impact: "wrong total",
    remediation: "deduplicate event ID",
    disposition: "open" as const,
  };
  const feedback = repairFeedback([{
    verdict: "rejected",
    feedback: "",
    findings: [finding, finding, { ...finding, disposition: "fixed", title: "old issue" }],
  }]);
  match(feedback, /ledger.ts:24.*duplicates.*deduplicate event ID/);
  equal(feedback.split("Double payment").length, 2);
  doesNotMatch(feedback, /old issue/);
});
