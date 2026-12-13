/** Keep constant-size high-water marks across suites. Resource samples follow child shutdown. */
export function createSoakHealth() {
  const metrics = {};
  let busy = 0;
  let rounds = 0;
  let firstFailure;
  function measure(key, value) {
    if (value === null) return;
    const entry = metrics[key] ??= { first: value, min: value, max: value, last: value };
    entry.min = Math.min(entry.min, value);
    entry.max = Math.max(entry.max, value);
    entry.last = value;
  }

  return {
    record(sample) {
      rounds++;
      for (const key of ["heapBytes", "rssBytes", "openDescriptors", "childHandles"])
        measure(key, sample[key]);
      for (const [name, bytes] of Object.entries(sample.taskStorageBytes))
        measure("storage:" + name, bytes);
      busy = sample.childHandles > 0 ? busy + 1 : 0;
      const retained = Object.keys(sample.retained).filter(name => sample.retained[name] > 0);
      const reason = !sample.passed
        ? "acceptance_failed"
        : retained.length
        ? "retained_instances"
        : busy >= 2
        ? "unsettled_children"
        : undefined;
      if (reason) firstFailure ??= { round: rounds, reason, retained };
      return firstFailure;
    },
    summary() {
      return structuredClone({ rounds, metrics, firstFailure });
    },
  };
}
