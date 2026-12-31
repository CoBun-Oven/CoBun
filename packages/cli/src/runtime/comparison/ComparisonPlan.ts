import { z } from "zod";
import type { CoBunConfig } from "@cobun-oven/config";
import { resolveSessionModelPrice } from "@cobun-oven/core";
import { resolveModelCanonicalName } from "@cobun-oven/model-providers";

export const comparisonName = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_./:+-]{0,199}$/);
export const comparisonChoice = z.strictObject({
  provider: comparisonName,
  models: z.array(comparisonName).min(2).max(3),
  budget: z.number().min(0.001).max(1000),
  edits: z.boolean(),
});

/** Reference workload, not a prediction of prompt length or a provider invoice. */
export function referenceCost(config: CoBunConfig, model: string) {
  const price = resolveSessionModelPrice(config.pricing, model);
  if (!price || !Number.isFinite(price.inputCostPer1M) || !Number.isFinite(price.outputCostPer1M))
    return;
  return (price.inputCostPer1M * 8000 + price.outputCostPer1M * 2000) / 1e6;
}

/** CLI and desktop must use identical admission, price and per-model budget rules. */
export function comparisonPlan(config: CoBunConfig, choice: z.infer<typeof comparisonChoice>) {
  const { provider, models, budget } = comparisonChoice.parse(choice);
  if (new Set(models.map(m => resolveModelCanonicalName(m))).size !== models.length)
    throw Error("Choose distinct models.");
  if (!Object.hasOwn(config.providers, provider)) throw Error("Unknown provider.");
  const per = Math.min(config.budgetLimit, budget / models.length);
  if (!(per > 0)) throw Error("No available budget.");
  const estimate = models.reduce((sum, model) => {
    const cost = referenceCost(config, model);
    if (cost === undefined) throw Error("Missing pricing for " + model + ". No model started.");
    return sum + cost;
  }, 0);
  return { per, estimate };
}
