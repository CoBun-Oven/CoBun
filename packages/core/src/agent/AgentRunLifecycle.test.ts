import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { AgentRunLifecycle } from "./AgentRunLifecycle.js";

const context = "session";
describe("agent run lifecycle", () => {
  it("rejects overlapping starts and releases ownership after failure", async () => {
    const lifecycle = new AgentRunLifecycle();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = lifecycle.run(context, () => gate);
    await expect(lifecycle.run(context, async () => undefined)).rejects.toThrow(
      "active run",
    );
    release();
    await first;
    await expect(
      lifecycle.run(context, async () => {
        throw new Error("failed");
      }),
    ).rejects.toThrow("failed");
    await expect(lifecycle.run(context, async () => "next")).resolves.toBe(
      "next",
    );
  });
  it("cancels hooks before a model step exists and gives the next run a fresh signal", async () => {
    const lifecycle = new AgentRunLifecycle();
    await lifecycle.run(context, async () => {
      const signal = lifecycle.signalFor();
      lifecycle.abort();
      expect(signal?.aborted).toBe(true);
    });
    expect(lifecycle.signalFor()).toBeUndefined();
    await lifecycle.run(context, async () => {
      expect(lifecycle.signalFor()?.aborted).toBe(false);
      const step = new AbortController();
      const combined = lifecycle.signalFor(step.signal);
      step.abort();
      expect(combined?.aborted).toBe(true);
    });
  });
  it("renews interrupted steps without reviving a cancelled run", async () => {
    const lifecycle = new AgentRunLifecycle();
    await lifecycle.run(context, async () => {
      const first = lifecycle.beginStep();
      lifecycle.interruptStep();
      expect(first.aborted).toBe(true);
      expect(lifecycle.signalFor()?.aborted).toBe(false);
      lifecycle.endStep();
      expect(() => lifecycle.requireStepSignal()).toThrow("active model turn");
      const resumed = lifecycle.beginStep();
      expect(lifecycle.requireStepSignal()).toBe(resumed);
      expect(resumed.aborted).toBe(false);
      lifecycle.abort();
      expect(resumed.aborted).toBe(true);
      expect(lifecycle.beginStep().aborted).toBe(true);
    });
    expect(lifecycle.activeSignal).toBeUndefined();
  });
});
