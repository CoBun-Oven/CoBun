import { AsyncLocalStorage } from "node:async_hooks";
import type { WorkspaceCommandAdmission } from "@cobun-oven/shared";
import type { StartBackgroundCommandRequest } from "./Contracts.js";

export interface BackgroundCommandScope {
  sessionId: string;
  admission: AbortController;
  stopping?: Promise<void>;
}

/** Freeze launch data across asynchronous admission. Authority and cancellation remain live. */
function capture(request: StartBackgroundCommandRequest): StartBackgroundCommandRequest {
  return {
    ...request,
    invocation: request.invocation
      && { file: request.invocation.file, args: [...request.invocation.args] },
    environment: request.environment && { ...request.environment },
    sandbox: request.sandbox && structuredClone(request.sandbox),
  };
}

/** Own the lifetime of turns and admissions independently of retained task records. */
export class CommandAdmission {
  private readonly runScope = new AsyncLocalStorage<BackgroundCommandScope>();
  private readonly scopes = new Set<BackgroundCommandScope>();
  private readonly pending = new Map<AbortController, string>();
  constructor(private readonly stopOwned: (scope: BackgroundCommandScope) => Promise<void>) {}
  public async withRunScope<T>(
    sessionId: string,
    signal: AbortSignal | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    const scope: BackgroundCommandScope = { sessionId, admission: new AbortController() };
    this.scopes.add(scope);
    const stop = () => {
      void this.stopScope(scope).catch(() => {}); // Awaited below before the owner returns.
    };
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    try {
      return await this.runScope.run(scope, run);
    } catch (error) {
      await this.stopScope(scope);
      throw error;
    } finally {
      signal?.removeEventListener("abort", stop);
      this.scopes.delete(scope);
      scope.admission.abort();
      await scope.stopping;
    }
  }

  /** Wait for this turn's processes before rollback or a terminal cancellation receipt. */
  public async stopCurrentRun(): Promise<void> {
    const scope = this.runScope.getStore();
    if (scope) await this.stopScope(scope);
  }

  private stopScope(scope: BackgroundCommandScope): Promise<void> {
    scope.admission.abort();
    return scope.stopping ??= this.stopOwned(scope);
  }

  cancel(sessionId?: string): void {
    for (const scope of this.scopes)
      if (sessionId === undefined || scope.sessionId === sessionId) scope.admission.abort();
    for (const [controller, session] of this.pending)
      if (sessionId === undefined || session === sessionId) controller.abort();
  }
  async dispatch<T>(
    input: StartBackgroundCommandRequest,
    fence: WorkspaceCommandAdmission | undefined,
    launch: (
      request: StartBackgroundCommandRequest,
      owner: BackgroundCommandScope | undefined,
      signal: AbortSignal,
    ) => T,
  ): Promise<T> {
    const request = capture(input);
    const owner = this.runScope.getStore();
    if (owner && owner.sessionId !== request.sessionId)
      throw Error("Command belongs to another session.");
    const admission = new AbortController();
    const signals = [admission.signal];
    if (owner) signals.push(owner.admission.signal);
    if (request.signal) signals.push(request.signal);
    const signal = AbortSignal.any(signals);
    this.pending.set(admission, request.sessionId);
    try {
      signal.throwIfAborted();
      if (fence) await fence.wait(signal);
      signal.throwIfAborted();
      request.beforeSpawn?.();
      signal.throwIfAborted();
      return launch(request, owner, signal);
    } finally {
      this.pending.delete(admission);
    }
  }
}
