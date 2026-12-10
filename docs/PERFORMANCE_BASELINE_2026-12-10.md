# CoBun 检索与索引性能基线 · 2026-12-10

本基线由可复现脚本 [bench-retrieval.mjs](../scripts/bench-retrieval.mjs) 在本地临时工作区实测采集，用于为后续检索优化（例如大仓库按需加载或缓存布局调整）提供对比依据。

## 测试环境

- **时间**: `2026-12-10T03:48:17.215Z`
- **运行时**: Node `v26.13.1` on `darwin/arm64`（APFS 本地磁盘）
- **索引实现**: [SymbolIndexer](../packages/context-engine/src/indexing/SymbolIndexer.ts) · [IndexPublication](../packages/context-engine/src/indexing/IndexPublication.ts) · [WorkspaceRetrievalService](../packages/context-engine/src/retrieval/WorkspaceRetrievalService.ts)
- **检索模式**: 本地词法（BM25）与 AST 符号分块（未触发外部嵌入 API）

## 实测结果（p50 / p95）

| 仓库规模 | 文件数 | 样本数 | 冷启动索引 p50 / p95 (ms) | 无变化刷新 p50 / p95 (ms) | 单文件修改 + `settle()` p50 / p95 (ms) | Top-5 检索延迟 p50 / p95 (ms) | Top-5 召回率 | 磁盘索引占用 | 进程峰值 RSS |
| -------- | -----: | -----: | ------------------------: | ------------------------: | -------------------------------------: | ----------------------------: | -----------: | -----------: | -----------: |
| Small    |     15 |      5 |           177.48 / 422.22 |            99.89 / 340.81 |                        144.14 / 319.09 |                   0.10 / 1.76 |         100% |      54.5 KB |     123.5 MB |
| Medium   |    120 |      3 |           482.05 / 488.42 |           150.43 / 160.63 |                        133.70 / 175.19 |                   0.19 / 0.53 |         100% |     442.7 KB |     150.1 MB |
| Large    |    600 |      3 |       1,769.43 / 2,017.87 |           304.17 / 327.61 |                        428.90 / 557.94 |                   1.83 / 9.01 |         100% |     2,245 KB |     242.3 MB |

## 双进程锁竞争与等待取消

- **场景**: 子进程持有 `index-writer.sqlite` 写锁，父进程调用 `SymbolIndexer.index({ signal })` 在等待 50 ms 后发送 `AbortSignal`。
- **实测结果**: 状态精确返回 `aborted`，自触发取消至调用退出耗时 **7.13 ms**；持锁子进程不受影响并在释放锁后完成发布。

## 后续观测重点

- 600 文件仓库的冷启动与无变化扫描（p50 ≈ 1.77 s / 304 ms）目前受 `publishIndex` 中每代复制 `symbols.json`、`vector_store.json`、`bm25_store.json`、`embedding_cache.json`（APFS `COPYFILE_FICLONE` 约 2.2 MB 总索引）影响较小；在更大仓库或非 COW 文件系统上可重点关注增量代复制策略与分片存储。
- 真实模型提供方首次响应、重试成功率及任务级真实花费由 `cobun eval` / `cobun bench` 单独记录（本基线不代替线上网络成本指标）。
