import { roleModel } from "@cobun-oven/config";
import { restrictedModel, routeModel, type ModelRoutingInput } from "../ModelRouter.js";
import { isTaskInstructionMessage } from "../MessageBuilder.js";
import type { AgentReplyDraft } from "../AgentReplyDraft.js";
import { wasModelRequestRejected } from "../AgentModelRequest.js";
import { AgentLoopExecutionError, safeAgentLoopErrorMessage } from "../AgentRunOutcome.js";
import {
  isProviderError,
  resolveModelCapabilities,
  type ModelProvider,
} from "@cobun-oven/model-providers";
import type { UserInteraction } from "../AgentInteraction.js";
import picocolors from "picocolors";
import {
  isContextWindowError,
  isOutputTokenLimitError,
  type ContextWindowStatus,
} from "../ContextWindowManager.js";
import type { HistoryCompactionResult } from "../HistoryBudgetController.js";
import type { AgentLoopOptions } from "../AgentSessionBootstrap.js";
import type { AgentTurnContext } from "./AgentRunPorts.js";

export interface RecoveryContext
  extends Pick<AgentTurnContext, "state" | "config" | "interaction" | "sessionManager">
{
  provider: ModelProvider;
  options: Pick<AgentLoopOptions, "modelOverride" | "taskEffort">;
  getContextWindowStatus(model: string): ContextWindowStatus;
  compactHistory(
    mode: "automatic",
    target: number,
    model: string,
  ): Promise<HistoryCompactionResult>;
  showAutomaticCompactionResult(result: HistoryCompactionResult): void;
}

/** Automatic lanes and recovery must retain the capabilities the user selected. */
export function turnRoleModel(
  host: Pick<RecoveryContext, "provider" | "config" | "state" | "options">,
  role: "fast" | "coder",
) {
  const model = roleModel(host.config, role);
  const fallback = host.config.models.default;
  if (model === fallback) return model;
  const effort = host.options?.taskEffort;
  const images = host.state.history.some(message =>
    message.role === "user" && message.content.some(part => part.type === "image")
  );
  if (!effort && !images) return model;
  const caps = resolveModelCapabilities(host.provider, model);
  if (
    (images && !caps.vision)
    || (effort && (!caps.thinking || !caps.reasoningEfforts?.includes(effort)))
  ) return fallback;
  return model;
}

interface AttemptEvidence {
  activeModel: string;
  signal: AbortSignal;
  draft: AgentReplyDraft;
  responseObserved: boolean;
  providerRequestId?: string;
}

function waitForAgentRetry(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    // Provider retry is foreground Agent work. An unreferenced timer can make
    // Node exit while the top-level Agent promise is still awaiting recovery.
    const onAbort = () => {
      clearTimeout(timeout);
      cleanup();
      reject(
        signal?.reason
          ?? new DOMException("The user aborted a request.", "AbortError"),
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

// Recovery prompts survive a restart. An interrupted draft is not a successful response.
function precedingOutputRetries(history: RecoveryContext["state"]["history"]): number {
  let count = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (isTaskInstructionMessage(message) || message.role === "tool") break;
    if (
      message.role === "assistant" && message.metadata?.incomplete !== true
      && message.metadata?.completionStatus !== "interrupted"
    ) break;
    if (
      message.role === "user" && message.metadata?.kind === "output_limit_recovery" && ++count >= 2
    ) break;
  }
  return count;
}

/** Recovery limits apply to consecutive failures within a run. Routing survives successful steps. */
export class AgentModelPolicy {
  private selectedModel: string | null = null;
  private fallbackModel: string | null = null;
  private fallbackExpiresAfterAttempt = 0;
  private contextOverflowRetries = 0;

  private providerRetries = 0;

  public get activeModel(): string | null {
    return this.selectedModel;
  }

  /** Keep the current lane between steps without persisting explicit overrides. */
  public select(input: Omit<ModelRoutingInput, "fallbackModel" | "activeModel">) {
    // A live catalog refresh may retire a lane between two steps.
    if (this.fallbackModel && this.fallbackModel !== input.fastModel) this.fallbackModel = null;
    if (
      this.selectedModel
      && ![input.fastModel, input.qualityModel, input.defaultModel].includes(this.selectedModel)
    ) this.selectedModel = null;
    const decision = routeModel({
      ...input,
      activeModel: this.selectedModel ?? undefined,
      fallbackModel: input.lockedModel ? undefined : this.fallbackModel ?? undefined,
    });
    if (!input.lockedModel) this.selectedModel = decision.model;
    return decision;
  }

  public expireFallback(attempt: number, interaction: Pick<UserInteraction, "showText">): void {
    // Degraded-lane recovery: after the cooldown, drop the fallback so
    // routing can return to the quality lane instead of finishing the
    // whole run on the fast model.
    if (
      this.fallbackModel
      && attempt > this.fallbackExpiresAfterAttempt
    ) {
      this.fallbackModel = null;
      this.selectedModel = null;
      interaction.showText(
        picocolors.gray(
          "● Provider pressure window passed; returning to the primary model lane.",
        ),
      );
    }
  }

  public resetRetries(): void {
    this.contextOverflowRetries = 0;

    this.providerRetries = 0;
  }

  /** Resolve only if another model attempt is appropriate. Preserve partial output on failure. */
  public async recover(
    host: RecoveryContext,
    chatError: unknown,
    evidence: AttemptEvidence,
  ): Promise<void> {
    const {
      activeModel,
      signal,
      draft,
      responseObserved,
      providerRequestId,
    } = evidence;
    const providerFailure = isProviderError(chatError)
      ? chatError
      : undefined;
    const unsafeReplay = responseObserved
      || providerFailure?.partialOutput || providerFailure?.delivery === "uncertain";
    // A long server cooldown must not be shortened by the outer loop or silently switch models.
    const safeToRepeat = !unsafeReplay && (providerFailure?.retryAfterMs ?? 0) <= 10_000
      && wasModelRequestRejected(providerFailure);
    if (
      providerFailure?.retryable
      && safeToRepeat
      && this.providerRetries < 2
    ) {
      this.providerRetries++;
      const retryDelayMs = Math.min(
        10_000,
        providerFailure.retryAfterMs
          ?? 250 * 2 ** this.providerRetries
            + Math.floor(Math.random() * 250),
      );
      host.sessionManager.logEvent("provider_retry_scheduled", {
        providerId: host.provider.id,
        model: activeModel,
        code: providerFailure.code,
        status: providerFailure.status,
        requestId: providerFailure.requestId,
        attempt: this.providerRetries,
        delayMs: retryDelayMs,
      });
      host.interaction.showText(
        picocolors.yellow(
          `⚠ ${activeModel} request failed transiently; retrying in ${
            Math.ceil(retryDelayMs / 1000)
          }s (${this.providerRetries}/2).`,
        ),
      );
      await waitForAgentRetry(
        retryDelayMs,
        signal,
      );
      return;
    }
    const outputLimitReached = isOutputTokenLimitError(chatError);
    const retry = outputLimitReached ? precedingOutputRetries(host.state.history) + 1 : 0;
    if (outputLimitReached && retry <= 2) {
      draft.interrupt(host.state.history, providerRequestId ? { providerRequestId } : {});
      host.sessionManager.logEvent("model_output_limit_recovery", {
        model: activeModel,
        retry,
        attempt: host.state.attemptCount,
      });
      host.state.history.push({
        id: `msg_output_limit_recovery_${Date.now()}`,
        role: "user",
        createdAt: new Date().toISOString(),
        content: [
          {
            type: "text",
            text: [
              "CoBun recovery instruction: the previous response exceeded the model's output-token allowance before its actions could be completed.",
              "Continue the same task with at most one tool call per turn. Omit narration, send complete arguments and defer other actions. Never write a partial file.",
              ...(retry > 1
                ? [
                  "The retry also exceeded the limit. Use a smaller targeted edit if available. If the next step cannot fit, briefly report the blocker instead of repeating it.",
                ]
                : []),
              "Reuse completed tool results. Continue only with authorized steps, respect explicit pause points, and report what remains if blocked.",
              ...(host.state.attemptCount >= host.state.maxAttempts
                ? ["This request paused before a retry. Resume from the last confirmed action."]
                : []),
            ].join(" "),
          },
        ],
        metadata: { kind: "output_limit_recovery" },
      });
      host.sessionManager.saveHistory(host.state.history);
      host.interaction.showText(
        picocolors.yellow(
          `⚠ ${activeModel} exceeded its output limit. ${
            host.state.attemptCount >= host.state.maxAttempts
              ? "Recovery saved for resume"
              : "Retrying one step at a time"
          } (${retry}/2).`,
        ),
      );
      return;
    }
    const contextWindowRejected = !unsafeReplay && host.config.context.autoCompact
      && this.contextOverflowRetries < 2
      && isContextWindowError(chatError);
    if (contextWindowRejected) {
      this.contextOverflowRetries++;
      const retryStatus = host.getContextWindowStatus(activeModel);
      const adaptiveRatio = this.contextOverflowRetries === 1 ? 0.6 : 0.4;
      const compacted = await host.compactHistory(
        "automatic",
        Math.max(
          256,
          Math.floor(
            Math.min(
              retryStatus.compactAtTokens * 0.5,
              retryStatus.estimatedHistoryTokens * adaptiveRatio,
            ),
          ),
        ),
        activeModel,
      );
      if (compacted.changed) {
        host.interaction.showText(
          picocolors.yellow(
            `⚠ ${activeModel} rejected the context length; CoBun compacted it and is retrying (${this.contextOverflowRetries}/2).`,
          ),
        );
        host.showAutomaticCompactionResult(compacted);
        return;
      }
    }
    const fastModel = turnRoleModel(host, "fast");
    const canFallbackToFastModel = !this.fallbackModel
      && !restrictedModel(host.config.models.default, host.options?.modelOverride)
      && activeModel !== fastModel
      && Boolean(fastModel)
      && providerFailure && safeToRepeat && [
      "RATE_LIMIT",
      "SERVER",
      "OVERLOADED",
      "TIMEOUT",
      "TRANSPORT",
      "STREAM_CLOSED",
    ].includes(providerFailure.code);
    if (canFallbackToFastModel) {
      this.fallbackModel = fastModel;
      // Degradation is temporary: hold the fast lane for two more
      // attempts, then let routing try the quality lane again.
      this.fallbackExpiresAfterAttempt = host.state.attemptCount + 2;
      this.selectedModel = fastModel;
      host.interaction.showText(
        picocolors.yellow(
          `⚠ ${activeModel} is temporarily unavailable; retrying this turn with ${fastModel}.`,
        ),
      );
      return;
    }
    draft.interrupt(host.state.history, providerRequestId ? { providerRequestId } : {});
    const safeMessage = safeAgentLoopErrorMessage(chatError);
    host.interaction.showText(
      `[Error] LLM Call failed: ${safeMessage}`,
    );
    throw new AgentLoopExecutionError("provider_error", safeMessage);
  }
}
