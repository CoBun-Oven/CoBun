import picocolors from "picocolors";
import { promptCacheTrend, readRecentPromptCacheSlabs } from "@cobun-oven/core";

export function buildCacheDiagnostics(cwd: string): string {
  const recent = readRecentPromptCacheSlabs(cwd);
  if (!recent) {
    return picocolors.gray(
      "● No cache telemetry yet. Complete a request that reports cache usage.",
    );
  }
  const slabs = recent.slice(0, 5);

  if (slabs.length === 0) {
    return picocolors.gray(
      "● No readable cache slab metadata found.",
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
    const tokenDelta = (latest.tokenEstimate || 0) - (previous.tokenEstimate || 0);
    const tokenDeltaText = tokenDelta === 0
      ? "0t"
      : `${tokenDelta > 0 ? "+" : ""}${tokenDelta}t`;
    const sameHash = Boolean(latest.hash && previous.hash) && latest.hash === previous.hash;
    lines.push(
      picocolors.gray(
        `● Cache slab churn: ${slabs.length} retained, latest vs previous stable delta ${tokenDeltaText}, hash ${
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
          `● ${label}: no request telemetry yet${
            slab.lastPrimedAt ? ` (legacy metadata ${slab.lastPrimedAt})` : ""
          }.`,
        ),
      );
      continue;
    }

    const color = degraded
      ? picocolors.yellow
      : latest.hitRate > 0
      ? picocolors.green
      : picocolors.gray;
    lines.push(
      color(
        `● ${label}: latest ${Math.round(latest.hitRate * 100)}% hit, recent avg ${
          Math.round(
            (trend || 0) * 100,
          )
        }% (${latest.hitTokens}/${latest.inputTokens} tokens).`,
      ),
    );
  }

  return lines.join("\n");
}
