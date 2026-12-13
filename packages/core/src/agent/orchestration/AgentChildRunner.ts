import { ProjectMemoryStore } from "../../memory/ProjectMemoryStore.js";
import type { AgentBatch } from "./AgentBatch.js";
import {
  getInstalledExtensionToolContributions,
  setInstalledExtensionToolContributions,
  type CoBunConfig,
} from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { AgentLoop, type AgentLoopRunOutcome, type UserInteraction } from "../AgentLoop.js";
import {
  ORCHESTRATED_AGENT_SESSION_PATH,
  type AgentLoopOptions,
} from "../AgentSessionBootstrap.js";
import type { AgentRunTracker, TrackedAgentInput } from "./AgentRunTracker.js";

interface ChildRequest extends TrackedAgentInput {
  cwd: string;
  prompt: string;
  options: AgentLoopOptions;
  maxRepairAttempts?: number;
  signal?: AbortSignal;
  onStart?: (id: string) => void;
}
/** Own every child from durable registration through shutdown, including failed initialization. */
export class AgentChildRunner {
  constructor(
    private readonly cwd: string,
    private readonly config: CoBunConfig,
    private readonly provider: ModelProvider,
    private readonly interaction: UserInteraction,
    private readonly agentRunTracker: AgentRunTracker,
    private readonly activeLoops: Map<string, AgentLoop>,
    private readonly batches: AgentBatch,
    private readonly defaults: Pick<
      AgentLoopOptions,
      "nonInteractive" | "extraRules" | "autoContinueRunaway"
    > = {},
  ) {}
  async run(
    request: ChildRequest,
  ): Promise<{ outcome: AgentLoopRunOutcome; text: string; id: string }> {
    const { role, model, budgetFraction, signal } = request;
    signal?.throwIfAborted();
    const tracked = this.agentRunTracker.add(request);
    const id = tracked?.id ?? role.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 64);
    let loop: AgentLoop | undefined;
    const abort = () => {
      if (signal?.reason !== "prompt") loop?.abort("immediate");
    };
    try {
      this.agentRunTracker.markRunning(tracked);
      request.onStart?.(id);
      signal?.throwIfAborted();
      loop = AgentLoop.initialize(
        request.cwd,
        this.childConfig(budgetFraction, request.maxRepairAttempts),
        this.provider,
        request.prompt,
        this.interaction,
        {
          ...this.defaults,
          ...request.options,
          modelOverride: model,
          projectMemorySource: new ProjectMemoryStore(this.cwd),
          disableMcp: true,
          agent: { id, role, writeScopes: request.mode === "write" ? request.scopes : [] },
          sessionStorage: { workspaceRoot: this.cwd, path: ORCHESTRATED_AGENT_SESSION_PATH },
          sharedBudget: this.agentRunTracker.sharedBudget(),
        },
      );
      let outcome: AgentLoopRunOutcome | undefined;
      let text = "";
      let shutdownFailure: Error | undefined;
      let pending: Promise<void> | undefined;
      try {
        this.agentRunTracker.attachSession(tracked, loop.getSessionId());
        this.activeLoops.set(id, loop);
        signal?.addEventListener("abort", abort, { once: true });
        signal?.throwIfAborted();
        outcome = await loop.run();
        if (outcome.status === "completed" && request.mode === "read")
          text = lastAssistantText(loop);
      } finally {
        signal?.removeEventListener("abort", abort);
        this.activeLoops.delete(id);
        try {
          await loop.dispose();
        } catch (error) {
          this.batches.preserveWorkspace();
          shutdownFailure = Error(
            "Child shutdown could not be confirmed. Its workspace was preserved. "
              + (error instanceof Error ? error.message : ""),
            { cause: error },
          );
        }
        pending = loop.pendingToolSettlement();
        if (pending) this.batches.retainUntil(pending);
      }
      if (shutdownFailure) throw shutdownFailure;
      if (pending && outcome.status === "completed")
        throw Error("Cannot approve changes while a child tool is still running.");
      if (signal?.aborted && outcome.status === "completed")
        outcome = {
          status: "aborted",
          sessionId: outcome.sessionId,
          attempts: outcome.attempts,
          reason: "interrupted",
          message: "Agent was cancelled.",
        };
      this.agentRunTracker.markFinished(tracked, loop.getSessionCost(), outcome);
      return { outcome, text, id };
    } catch (error) {
      this.agentRunTracker.markFailed(tracked, loop?.getSessionCost() ?? 0, error);
      throw error;
    }
  }

  private childConfig(fraction: number, maxRepairAttempts?: number): CoBunConfig {
    const config = {
      ...this.config,
      autoCommit: false,
      budgetLimit: this.config.budgetLimit * fraction,
      context: {
        ...this.config.context,
        maxRepairAttempts: maxRepairAttempts ?? this.config.context.maxRepairAttempts,
      },
    };
    setInstalledExtensionToolContributions(
      config,
      getInstalledExtensionToolContributions(this.config),
    );
    return config;
  }

  get canRepair(): boolean {
    const usage = this.agentRunTracker.ledger;
    return usage.costKnown && usage.pendingCostUsd === 0
      && !usage.reachesBudget(this.config.budgetLimit) && this.batches.readyForHandoff;
  }
}
function lastAssistantText(loop: AgentLoop): string {
  const history = loop.getHistory();
  const message = [...history]
    .reverse()
    .find((item) => item.role === "assistant");
  return (
    message?.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim() || ""
  );
}
