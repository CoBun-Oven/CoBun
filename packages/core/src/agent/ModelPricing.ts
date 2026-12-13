import { resolveModelCanonicalName } from "@cobun-oven/model-providers";
import type { CoBunConfig } from "@cobun-oven/config";

/** Resolves a configured rate in UTC; unspecified weekdays retain daily pricing. */
export function resolveScheduledModelPrice(
  price: CoBunConfig["pricing"][string],
  now = new Date(),
): CoBunConfig["pricing"][string] {
  const scheduled = price.scheduled;
  if (!scheduled || now.getTime() < Date.parse(scheduled.effectiveAt))
    return price;
  if (scheduled.offPeakDatesUtc?.includes(now.toISOString().slice(0, 10)))
    return scheduled.offPeak;
  if (
    scheduled.peakDaysUtc
    && !scheduled.peakDaysUtc.includes(now.getUTCDay())
  ) {
    return scheduled.offPeak;
  }
  const minuteOfDay = now.getUTCHours() * 60 + now.getUTCMinutes();
  const isPeak = scheduled.peakHoursUtc.some((window) => {
    const [start, end] = window.split("-");
    const [startHour, startMinute] = start.split(":").map(Number);
    const [endHour, endMinute] = end.split(":").map(Number);
    const startMin = startHour * 60 + startMinute;
    const endMin = endHour * 60 + endMinute;
    return startMin <= endMin
      ? minuteOfDay >= startMin && minuteOfDay < endMin
      : minuteOfDay >= startMin || minuteOfDay < endMin;
  });
  return isPeak ? scheduled.peak : scheduled.offPeak;
}

/** Resolve the canonical model and its currently effective configured rate. */
export function resolveSessionModelPrice(pricing: CoBunConfig["pricing"], model: string) {
  const cleanModel = model.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
  const pricingModel = resolveModelCanonicalName(cleanModel);
  const direct = pricing?.[pricingModel];
  if (direct) return resolveScheduledModelPrice(direct);
  for (const key of Object.keys(pricing || {})) {
    if (key.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "") === pricingModel) {
      return resolveScheduledModelPrice(pricing[key]);
    }
  }
  return undefined;
}
