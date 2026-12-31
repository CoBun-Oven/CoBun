import picocolors from "picocolors";
import { promptCacheTrend, readRecentPromptCacheSlabs } from "@cobun-oven/core";

const recentReports = new WeakMap<
  object,
  { cwd: string; language: string; until: number; report: string }
>();
/** Avoid rescanning the project cache directory on successive status updates. */
export function statusCacheDiagnostics(owner: object, cwd: string, language: string) {
  const cached = recentReports.get(owner);
  if (
    cached && cached.cwd === cwd && cached.language === language && cached.until > performance.now()
  ) return cached.report;
  const report = buildCacheDiagnostics(cwd, language);
  recentReports.set(owner, { cwd, language, report, until: performance.now() + 3000 });
  return report;
}

export function buildCacheDiagnostics(cwd: string, language = "en"): string {
  const zh = language !== "en";
  const recent = readRecentPromptCacheSlabs(cwd);
  if (!recent) {
    return picocolors.gray(
      zh
        ? "● 暂无缓存用量记录。"
        : "● No cache telemetry yet. Complete a request that reports cache usage.",
    );
  }
  const slabs = recent.slice(0, 5);

  if (slabs.length === 0) {
    return picocolors.gray(
      zh ? "● 暂无可读的缓存记录。" : "● No readable cache slab metadata found.",
    );
  }

  const lines: string[] = [];
  const latestSlab = slabs[0];
  const previousSlab = slabs.slice(1).find(slab =>
    slab.provider === latestSlab.provider && slab.model === latestSlab.model
  );
  if (previousSlab) {
    const latest = latestSlab;
    const previous = previousSlab;
    const changes = [
      latest.systemHash && previous.systemHash && latest.systemHash !== previous.systemHash
      && (zh ? "系统提示或项目上下文" : "system or project context"),
      latest.toolSchemaHash && previous.toolSchemaHash
      && latest.toolSchemaHash !== previous.toolSchemaHash && (zh ? "工具定义" : "tool schemas"),
    ].filter(Boolean);
    if (changes.length)
      lines.push(
        picocolors.gray(
          (zh ? "● 同模型前缀差异 · " : "● Prefix differences for this model · ")
            + changes.join(" / "),
        ),
      );
    const tokenDelta = (latest.tokenEstimate || 0) - (previous.tokenEstimate || 0);
    const tokenDeltaText = tokenDelta === 0
      ? "0t"
      : `${tokenDelta > 0 ? "+" : ""}${tokenDelta}t`;
    const sameHash = Boolean(latest.hash && previous.hash) && latest.hash === previous.hash;
    lines.push(
      picocolors.gray(
        zh
          ? `● 同模型前缀 · ${sameHash ? "相同" : "已变化"} · 估算差值 ${tokenDeltaText}`
          : `● Cache slab churn: ${slabs.length} retained, latest vs previous stable delta ${tokenDeltaText}, hash ${
            sameHash ? "unchanged" : "changed"
          }.`,
      ),
    );
  }
  for (const slab of slabs) {
    const samples = (slab.telemetry || []).slice(-5);
    const latest = samples.at(-1);
    const trend = promptCacheTrend(samples)?.hitRate;
    // A cold baseline must not keep the slab yellow after later requests warm.
    const degraded = latest?.degraded ?? false;
    const route = latest?.apiFormat ? " route=" + latest.apiFormat : "";
    const label = `${slab.hash || "unknown"} model=${slab.model || "unknown"} stable=${
      slab.tokenEstimate || 0
    }t${route}`;

    if (!latest) {
      lines.push(
        picocolors.gray(
          zh
            ? `● ${slab.model} · 暂无用量记录`
            : `● ${label}: no request telemetry yet${
              slab.lastPrimedAt ? ` (legacy metadata ${slab.lastPrimedAt})` : ""
            }.`,
        ),
      );
      continue;
    }

    const prior = samples.slice(0, -1).filter(sample =>
      sample.apiFormat === latest.apiFormat && sample.modelVersion === latest.modelVersion
      && sample.resolvedModel === latest.resolvedModel && sample.inputTokens > 0
    );
    if (
      slab === latestSlab && prior.length >= 2 && latest.missTokens >= 8192
      && latest.missTokens > 3 * Math.max(...prior.map(sample => sample.missTokens))
    ) {
      lines.push(
        picocolors.yellow(
          zh
            ? "⚠ 未命中的输入量大幅增加，检查新附件、历史压缩和工具变更。"
            : "⚠ Uncached input spiked. Check new attachments, compaction and tool changes.",
        ),
      );
    }
    const color = degraded
      ? picocolors.yellow
      : latest.hitRate > 0
      ? picocolors.green
      : picocolors.gray;
    lines.push(
      color(
        zh
          ? `● ${slab.model} · 本次命中 ${Math.round(latest.hitRate * 100)}% · 近期加权 ${
            Math.round((trend || 0) * 100)
          }% · ${latest.hitTokens}/${latest.inputTokens} tokens`
          : `● ${label}: latest ${Math.round(latest.hitRate * 100)}% hit, recent avg ${
            Math.round(
              (trend || 0) * 100,
            )
          }% (${latest.hitTokens}/${latest.inputTokens} tokens).`,
      ),
    );
  }

  return lines.join("\n");
}
