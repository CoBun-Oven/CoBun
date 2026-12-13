/** Run ordered cleanup steps to completion and preserve each failure for the caller. */
export async function runCleanupSteps(...steps: Array<() => unknown>): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Multiple cleanup steps failed.");
}
