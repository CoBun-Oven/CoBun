import { it, expect } from "../../../../scripts/testing/support.mjs";
import { estimateTokenCount, contextTerms } from "@cobun-oven/shared";
import { chunkHeader } from "../search/ChunkFormat.js";
import { evidenceWindow } from "./EvidenceWindow.js";
const metadata = {
  filePath: "src/pay.ts",
  startLine: 31,
  endLine: 530,
  symbolName: "checkout",
  symbolType: "function",
};
const lines = Array.from({ length: 500 }, (_, i) => "const amount" + i + " = " + i + ";");
lines[422] = "// 退款金额由 finalRefund 决定";
lines[423] = "// Bearer " + "x".repeat(48);
const result = {
  id: "checkout",
  hybridScore: 0.01,
  metadata,
  text: chunkHeader(metadata) + lines.join("\n"),
};

it("shows the exact matching lines of a large function with bounded source attribution", () => {
  const text = evidenceWindow(result, contextTerms("查一下退款金额 finalRefund"), 220);
  expect(text).toContain("src/pay.ts");
  expect(text).toContain(lines[422]);
  expect(text).not.toContain("x".repeat(48));
  expect(estimateTokenCount(text)).toBeLessThanOrEqual(220);
  const range = /lines (\d+)-(\d+)/.exec(text)!;
  expect(Number(range[1]) + text.split("\n").indexOf(lines[422]) - 1).toBe(453);
  expect(Number(range[2]) - Number(range[1]) + 1).toBe(text.split("\n").length - 1);
});
it("never invents line offsets for a chunk with no canonical header", () => {
  const text = evidenceWindow(
    { ...result, text: lines.join("\n") },
    contextTerms("finalRefund"),
    150,
  );
  expect(text).not.toContain("excerpt, lines");
  expect(estimateTokenCount(text)).toBeLessThanOrEqual(150);
});
