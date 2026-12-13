import { eventBus } from "../events/EventBus.js";
import { randomUUID } from "crypto";

/** Own whole-run cancellation and reject overlapping mutations of one loop. */
export class AgentRunLifecycle {
  private controller?: AbortController;

  private step?: AbortController;

  /** Each model request and its tool batch share an interruptible step. */
  public beginStep(): AbortSignal {
    this.step = new AbortController();
    if (this.controller?.signal.aborted) this.step.abort();
    return this.step.signal;
  }

  public endStep(): void {
    this.step = undefined;
  }

  public get stepSignal(): AbortSignal | undefined {
    return this.step?.signal;
  }

  public get activeSignal(): AbortSignal | undefined {
    return this.stepSignal ?? this.controller?.signal;
  }

  /** Resolve dynamically so resumed serial calls do not reuse an interrupted signal. */
  public requireStepSignal(): AbortSignal {
    if (!this.step) throw new Error("Tool dispatch requires an active model turn.");
    return this.step.signal;
  }

  public interruptStep(): void {
    this.step?.abort();
  }

  public abort(): void {
    this.controller?.abort();
    this.interruptStep();
  }

  public signalFor(step?: AbortSignal): AbortSignal | undefined {
    const run = this.controller?.signal;
    return run && step ? AbortSignal.any([run, step]) : (run ?? step);
  }

  public assertIdle(): void {
    if (this.controller) throw new Error("Agent loop already has an active run.");
  }

  public async run<T>(
    sessionId: string,
    execute: () => Promise<T>,
    agent?: { id?: string; role?: string },
  ): Promise<T> {
    this.assertIdle();
    this.controller = new AbortController();
    try {
      return await eventBus.runWithRunContext(
        {
          sessionId,
          runId: randomUUID(),
          agentId: agent?.id,
          agentRole: agent?.role,
        },
        execute,
      );
    } finally {
      this.endStep();
      this.controller = undefined;
    }
  }
}
