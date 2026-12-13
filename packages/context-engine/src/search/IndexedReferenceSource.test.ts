import { expect, it } from "../../../../scripts/testing/support.mjs";
import { ASTChunker } from "../indexing/ASTChunker.js";
import { createIndexedReferenceSource } from "./IndexedReferenceSource.js";

it("deduplicates overlapped source lines while retaining their original locations", async () => {
  const text = Array.from(
    { length: 95 },
    (_, index) => index === 75 ? "target();" : "",
  ).join("\r\n");
  const chunks = ASTChunker.chunkFile(text, "caller.ts", []);
  expect(chunks).toHaveLength(2);
  const references = createIndexedReferenceSource(chunks);
  const files = [];
  for await (const file of references(["target"])) files.push(file);
  expect(files).toHaveLength(1);
  const hits = [...files[0].lines.entries()].filter(([, line]) => line?.includes("target"));
  expect(hits).toEqual([[75, "target();"]]);
});

it("stops scanning candidate chunks on caller cancellation", async () => {
  const controller = new AbortController();
  const docs = ASTChunker.chunkFile("target();", "caller.ts", []);
  const candidate = createIndexedReferenceSource(docs)(["target"], controller.signal);
  controller.abort();
  await expect(candidate[Symbol.asyncIterator]().next()).rejects.toThrow();
});
