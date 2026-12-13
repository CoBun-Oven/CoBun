export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Merge records only. Lists are replacements and prototype keys are never data paths. */
export function mergeConfig<T>(target: T, source: unknown): T {
  if (!isRecord(source)) return target;
  const result: Record<string, unknown> = isRecord(target)
    ? { ...target }
    : {};
  for (const key of Object.keys(source)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    const sourceValue = source[key];
    if (isRecord(sourceValue)) {
      result[key] = mergeConfig(result[key] ?? {}, sourceValue);
    } else if (sourceValue !== undefined) {
      result[key] = sourceValue;
    }
  }
  return result as T;
}
