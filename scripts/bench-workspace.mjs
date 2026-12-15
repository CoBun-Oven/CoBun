import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceRetrievalService } from "../packages/context-engine/dist/index.js";

// Repeated declarations, natural-language queries and path clues across the default index limit.
const cwd = mkdtempSync(join(tmpdir(), "cobun-workspace-"));
const cases = [
  ["checkout/refunds", "核对退款金额并生成收据", "订单退款金额怎么算"],
  ["launch/window", "保留窗口尺寸与边栏宽度", "恢复窗口尺寸"],
  ["projects/sort", "拖动排序后持久化项目位置", "项目拖动排序"],
  ["updater/mirror", "下载节点断点续传校验", "跨节点断点续传"],
  ["tasks/recovery", "中断恢复后保留最新指令", "任务中断恢复"],
  ["server/cache", "HTTPResponseCache", "HTTP response cache"],
  ["api/voucher", "voucherExpiryDate", "voucher expiry"],
  ["invoice/discount", "seasonalDiscount", "invoice discount calculate"],
  ["accounts/settlement", "batchLedgerRows", "accounts/settlement/worker.ts"],
  ["storage/quota", "storageCapacity", "storage quota"],
];
const results = [];
const start = performance.now();
try {
  for (let i = 0; i < 5000; i++) {
    const [folder, detail] = cases[i] ?? ["src/team" + i, "dummyRecord" + i];
    mkdirSync(join(cwd, folder), { recursive: true });
    writeFileSync(
      join(cwd, folder, "worker.ts"),
      "export function calculate() { return " + JSON.stringify(detail) + "; }\n",
    );
  }
  const service = new WorkspaceRetrievalService(cwd);
  const begin = performance.now();
  const prepared = await service.prepare();
  const loaded = performance.now();
  for (const [folder, , query] of cases) {
    const before = performance.now();
    const hits = await prepared.search.search(query, async () => [], { limit: 5 });
    const rank =
      hits.findIndex(h => h.metadata?.filePath.replaceAll("\\", "/") === folder + "/worker.ts") + 1;
    results.push({ query, rank, ms: Math.round(performance.now() - before) });
  }
  writeFileSync(
    join(cwd, cases[0][0], "worker.ts"),
    'export function calculate() { return "replacementIssued"; }\n',
  );
  service.invalidate();
  const stale = prepared.isCurrentEvidence();
  const edited = performance.now();
  await service.settle();
  const current = await service.prepare();
  const refresh = performance.now() - edited;
  const newHits = await current.search.search("replacementIssued", async () => [], { limit: 5 });
  const oldHits = await current.search.search("核对退款金额并生成收据", async () => [], {
    limit: 5,
  });
  const fresh =
    newHits[0]?.metadata?.filePath.replaceAll("\\", "/") === "checkout/refunds/worker.ts"
    && !oldHits.some(h => h.text.includes("核对退款"));
  const recall = results.filter(r => r.rank > 0).length;
  console.log(
    JSON.stringify(
      {
        results,
        recall,
        stale,
        fresh,
        coldMs: Math.round(loaded - begin),
        refreshMs: Math.round(refresh),
        totalMs: Math.round(performance.now() - start),
        rssMiB: Math.round(process.memoryUsage().rss / 1048576),
      },
      null,
      2,
    ),
  );
  if (stale || !fresh || recall !== cases.length) process.exitCode = 1;
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
