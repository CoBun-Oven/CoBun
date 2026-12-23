import { z } from "zod";
import { projectMemoryText } from "../../memory/MemoryProjection.js";
import { activePlan, planContext } from "../TaskProgress.js";
import { projectAgentHistory, recentReadPaths } from "../ReadProgress.js";
import { AgentToolCatalog } from "../AgentToolCatalog.js";
import {
  resolveModelThinkingPolicy,
  resolveModelCapabilities,
  type ModelProvider,
  type ModelChatInput,
  type CoBunMessage,
} from "@cobun-oven/model-providers";
import type { ContextPackBuilder, ContextPack } from "@cobun-oven/context-engine";
import {
  mediaGuidance,
  mediaRequest,
  refreshMediaTools,
  type ToolRegistry,
} from "@cobun-oven/tools";
import {
  latestTaskInstruction,
  latestTaskRoot,
  MessageBuilder,
  sanitizeVisualObservationsForModel,
} from "../MessageBuilder.js";
import { PromptCacheSlabBuilder } from "../PromptCacheSlab.js";
import { Planner } from "../Planner.js";
import { getTurnRoutingContext } from "../TurnRoutingContext.js";
import { classifyTaskComplexity } from "../ModelRouter.js";
import type { ProjectMemoryStore } from "../../memory/ProjectMemoryStore.js";
import { eventBus } from "../../events/EventBus.js";
import type { ContextWindowStatus } from "../ContextWindowManager.js";
import type { HistoryCompactionResult } from "../HistoryBudgetController.js";
import { generateNativeToolsPrompt, generateXMLToolsPrompt } from "../AgentToolProtocol.js";
import type { AgentLoopOptions } from "../AgentSessionBootstrap.js";
import type { AgentTurnContext } from "./AgentRunPorts.js";
import { turnRoleModel, type AgentModelPolicy } from "./AgentModelPolicy.js";

/** Reuse immutable prompt inputs across model attempts until the workspace context changes. */
export interface AgentPromptCache {
  context: ContextPack | null;
  instructionId?: string;
  mediaInstruction?: string;
  earlierEdits?: readonly string[];
  mediaConfig?: AgentTurnContext["config"] & {
    sessionModels?: ReturnType<AgentTurnContext["sessionManager"]["getSessionModels"]>;
  };
}

interface PromptContext extends Omit<AgentTurnContext, "interaction"> {
  options: Pick<
    AgentLoopOptions,
    | "modelOverride"
    | "forcedSkills"
    | "extraRules"
    | "stageOutputs"
    | "allowedTools"
    | "disallowedTools"
    | "memoryMode"
    | "systemPromptOverride"
    | "thinkingEffort"
    | "taskEffort"
  >;
  provider: ModelProvider;
  toolRegistry: ToolRegistry;
  contextBuilder: Pick<ContextPackBuilder, "build">;
  projectMemoryStore: Pick<ProjectMemoryStore, "read">;
  userId: string;
  signal?: AbortSignal;
  cache: AgentPromptCache;
  modifiedFiles: readonly string[];
  routing: Pick<AgentModelPolicy, "select">;
  finalResponseOnlyReason: string | null;
  reportSkillContext(pack: ContextPack): void;
  deliverNotifications(): void;
  getContextWindowStatus(model: string): ContextWindowStatus;
  compactOversizedRequest(
    model: string,
    system: string,
    messages: CoBunMessage[],
    tools?: ModelChatInput["tools"],
    memory?: string,
  ): Promise<HistoryCompactionResult | null>;
  showAutomaticCompactionResult(result: HistoryCompactionResult): void;
}

const submittedMedia = z.object({
  status: z.literal("pending"),
  job: z.string().min(1).max(161),
  path: z.string().max(128),
});

/** Follow a direct asynchronous submission once. Never infer a job from prose or send the prompt again. */
function mediaPoll(history: readonly CoBunMessage[]) {
  const owner = history.at(-2), result = history.at(-1);
  const call = owner?.content[0], reply = result?.content[0];
  if (
    owner?.role !== "assistant" || owner.metadata?.kind !== "media_request"
    || call?.type !== "tool_call" || result?.role !== "tool" || reply?.type !== "tool_result"
    || reply.toolResult.isError || reply.toolResult.toolCallId !== call.toolCall.id
    || reply.toolResult.name !== call.toolCall.name
    || !["generate_image", "generate_video"].includes(call.toolCall.name)
  ) return;
  try {
    const { path, job } = submittedMedia.parse(JSON.parse(reply.toolResult.content));
    const original = z.object({ path: z.literal(path), prompt: z.string() });
    if (original.safeParse(JSON.parse(call.toolCall.arguments)).success)
      return { name: call.toolCall.name, input: { path, job } };
  } catch {
    return;
  }
}

/** Build one provider request and freeze the admitted tools used to interpret its reply. */
export async function prepareAgentPrompt(host: PromptContext, runStartedAt: Date) {
  const routingContext = getTurnRoutingContext(
    host.state.history,
    host.state.task,
    host.modifiedFiles,
  );
  const isRepairTurn = routingContext.repairTurn;
  const routingDecision = host.routing.select({
    ...routingContext,
    defaultModel: host.config.models.default,
    fastModel: turnRoleModel(host, "fast"),
    qualityModel: turnRoleModel(host, "coder"),
    lockedModel: host.options?.modelOverride,
  });
  const isComplexTask = classifyTaskComplexity(routingContext) === "complex";
  const activeModel = routingDecision.model;
  eventBus.emitEvent("model_routing", routingDecision);
  host.sessionManager.logEvent("model_routing", routingDecision);

  const instruction = latestTaskInstruction(host.state.history);
  const root = latestTaskRoot(host.state.history);
  const taskPlan = activePlan(
    host.sessionManager.getTaskPlan(),
    root?.id,
  );
  if (host.cache.instructionId !== instruction?.id) {
    // Freeze handoff facts per restart or correction. Avoid a new task-state message after every write.
    host.cache.earlierEdits = taskPlan?.binding?.deliverables?.filter(file =>
      host.modifiedFiles.includes(file)
    );
  }
  const maxTokens = Math.min(
    128_000,
    Math.max(512, Math.floor(host.getContextWindowStatus(activeModel).compactAtTokens * 0.4)),
  );
  if (
    !host.cache.context || host.cache.instructionId !== instruction?.id
    || host.cache.context.tokenBudget.max > maxTokens
  ) {
    const pack = await host.contextBuilder.build(
      host.state.relevantFiles,
      routingContext.query,
      {
        config: host.config,
        maxTokens,
        forcedSkills: host.options.forcedSkills,
        signal: host.signal,
        extraRules: host.options.extraRules,
      },
    );
    host.signal?.throwIfAborted();
    host.cache.context = pack;
    host.cache.instructionId = instruction?.id;
    host.reportSkillContext(pack);
  }
  // Pin the first routed model for this run, including any immediate follow-up polls.
  if (!host.cache.mediaConfig || host.cache.mediaInstruction !== instruction?.id) {
    host.cache.mediaInstruction = instruction?.id;
    host.cache.mediaConfig = {
      ...host.config,
      sessionModels: host.sessionManager.getSessionModels(),
      provider: { ...host.config.provider, default: host.provider.id },
      models: { ...host.config.models, default: activeModel },
    };
    refreshMediaTools(host.toolRegistry, host.cache.mediaConfig, {
      content: instruction?.role === "user" ? instruction.content : [],
      calls: () => host.sessionManager.getToolCalls(),
    });
  }
  const toolCatalog = new AgentToolCatalog(
    host.toolRegistry,
    host.config,
    {
      planningOnly: root?.metadata?.planningOnly === true,
      stageOutputs: host.options.stageOutputs,
      allowedTools: host.options.allowedTools,
      disallowedTools: host.options.disallowedTools,
      finalResponseOnly: Boolean(host.finalResponseOnlyReason),
    },
  );
  const toolDefs = toolCatalog.definitions;

  const capabilities = resolveModelCapabilities(
    host.provider,
    activeModel,
  );

  // DeepSeek cache-aware layering:
  // Stable system: core rules + canonical tool prompt + project profile.
  // The budgeted pack already contains its snapshot’s map. Turn context is persisted
  // before the current user request so older conversation prefixes remain
  // byte-stable across future turns.
  const projectMemory = host.options?.memoryMode === "none"
    ? undefined
    : host.projectMemoryStore.read();
  const baseSystemPrompt = host.options?.systemPromptOverride
    || Planner.makeSystemPrompt(
      activeModel,
      host.config.language,
      host.provider.id,
      undefined,
      undefined,
      undefined,
      capabilities.thinking,
    );
  const toolsPrompt = capabilities.toolCalls
    ? generateNativeToolsPrompt(toolDefs)
    : generateXMLToolsPrompt(toolDefs);
  // Only a fresh, single user text can propose a local submission.
  const block = instruction?.content[0];
  const proposal = ["plan", "strict"].includes(host.config.permissions.mode)
    ? undefined
    : instruction && instruction === host.state.history.at(-1) && instruction === root
        && !instruction.metadata?.kind && instruction.content.length === 1 && block?.type === "text"
    ? mediaRequest(block.text, host.cache.mediaConfig)
    : mediaPoll(host.state.history);
  const directMedia =
    proposal && toolCatalog.get(proposal.name)?.inputSchema.safeParse(proposal.input).success
      ? proposal
      : undefined;
  const contextPack = host.cache.context;
  const cacheSlab = PromptCacheSlabBuilder.build({
    cwd: host.cwd,
    provider: host.provider.id,
    model: activeModel,
    baseSystemPrompt,
    toolsPrompt:
      toolDefs.some(tool => tool.name === "generate_image" || tool.name === "generate_video")
        ? toolsPrompt + "\n" + mediaGuidance
        : toolsPrompt,
    tools: toolDefs,
    contextPack,
  });
  host.deliverNotifications();
  const builtMessages = MessageBuilder.build(cacheSlab.text, host.state, contextPack, {
    now: runStartedAt,
    sessionGoal: host.sessionManager.getActiveSession()?.goal,
    taskPlan: planContext(taskPlan, host.cache.earlierEdits),
  });
  const system = builtMessages.system;
  if (builtMessages.contextChanged) {
    host.sessionManager.saveHistory(builtMessages.messages);
    host.state.history = builtMessages.messages;
  }
  const memory = projectMemoryText(projectMemory, routingContext.query, () => [
    ...recentReadPaths(host.state.history, host.cwd),
    ...host.modifiedFiles.slice(-8),
    ...(taskPlan?.binding?.deliverables ?? []),
  ]);
  const requestCompaction = await host.compactOversizedRequest(
    activeModel,
    system,
    host.state.history,
    toolDefs,
    memory,
  );
  if (requestCompaction?.changed) host.showAutomaticCompactionResult(requestCompaction);
  // Keep persisted screenshots intact while stripping images ephemerally for text-only models.
  const messages = sanitizeVisualObservationsForModel(
    projectAgentHistory(
      host.state.history,
      memory,
      host.state.maxAttempts - host.state.attemptCount,
    ),
    capabilities.vision,
  );
  const supportsThinking = capabilities.thinking;
  const thinkingPolicy = resolveModelThinkingPolicy(activeModel, {
    isComplexTask,
    isRepairTurn,
    requestedEffort:
      host.options?.taskEffort && capabilities.reasoningEfforts?.includes(host.options.taskEffort)
        && (!host.options.modelOverride || activeModel === host.options.modelOverride)
        ? host.options.taskEffort
        : host.options?.thinkingEffort,
  });
  const thinkingEnabled = supportsThinking
    ? (thinkingPolicy?.enabled ?? Boolean(isRepairTurn || isComplexTask))
    : false;

  let thinkingBudget = thinkingPolicy?.budgetTokens ?? 1024;
  if (!thinkingPolicy && isRepairTurn) {
    thinkingBudget = 8192; // Max thinking budget for repair
  } else if (!thinkingPolicy && isComplexTask) {
    thinkingBudget = 4096; // Standard high thinking budget
  }

  const input: ModelChatInput = {
    model: activeModel,
    messages,
    system,
    tools: toolDefs,
    stream: true,
    maxTokens: host.getContextWindowStatus(activeModel).reservedOutputTokens,
    userId: host.userId,
    promptCacheKey: `cobun:${cacheSlab.hash.slice(0, 16)}:${host.state.sessionId.slice(0, 24)}`,
    // The Agent owns the retry budget and fallback policy. Prevent a
    // provider transport from nesting its own retries inside the loop.
    retryBudget: 0,
    thinking: supportsThinking
      ? {
        enabled: thinkingEnabled,
        budgetTokens: thinkingBudget,
        ...(thinkingPolicy ? { effort: thinkingPolicy.effort } : {}),
      }
      : undefined,
  };
  return {
    input,
    directMedia,
    cacheSlab,
    capabilities,
    toolCatalog,
    testCommand: contextPack.projectIndex.testCommands?.[0],
  };
}

export type PreparedAgentPrompt = Awaited<ReturnType<typeof prepareAgentPrompt>>;
