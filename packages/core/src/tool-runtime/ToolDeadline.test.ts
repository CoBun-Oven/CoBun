import { expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { startToolDeadline, toolTimeoutMs, waitForManagedShutdown } from "./ToolDeadline.js";

it("applies the tightest command limit without accepting timer overflow", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.tools.bash.timeoutMs = 9000;
  expect(toolTimeoutMs("bash", { timeoutMs: 10000 }, 12000, config)).toBe(9000);
  expect(toolTimeoutMs("run_tests", { timeoutMs: 3000 }, 5000, config)).toBe(3000);
  expect(toolTimeoutMs("bash", { timeoutMs: 0 }, 5000, config)).toBe(1000);
  expect(toolTimeoutMs("read_file", { timeoutMs: 5000 }, 20000, config)).toBe(20000);
  config.tools.bash.timeoutMs = Number.MAX_SAFE_INTEGER;
  expect(toolTimeoutMs("bash", {}, undefined, config)).toBe(2147483647);
});

it("retains the first cancellation reason and detaches the parent on disposal", async () => {
  const parent = new AbortController();
  const disposed = startToolDeadline(10000, parent.signal);
  disposed.dispose();
  const live = startToolDeadline(1, parent.signal);
  try {
    expect(await live.cancellation).toEqual({ kind: "timeout" });
    parent.abort();
    expect(live.cause).toBe("timeout");
    expect(disposed.signal.aborted).toBe(false);
  } finally {
    live.dispose();
  }
});

it("bounds process cleanup when a supervisor never acknowledges cancellation", async () => {
  vi.useFakeTimers();
  try {
    let returned = false;
    const pending = waitForManagedShutdown(new Promise<string>(() => {}), "cancelled").then(
      value => {
        returned = true;
        return value;
      },
    );
    await vi.advanceTimersByTimeAsync(4999);
    expect(returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe("cancelled");
  } finally {
    vi.useRealTimers();
  }
});
