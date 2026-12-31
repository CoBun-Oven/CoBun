import { isModelResponseEvidence } from "../AgentModelRequest.js";
import { omitRedactedThinking } from "@cobun-oven/session";
import { AgentReplyDraft } from "../AgentReplyDraft.js";
import type { AgentToolCatalog } from "../AgentToolCatalog.js";
import { AgentLoopExecutionError, safeAgentLoopErrorMessage } from "../AgentRunOutcome.js";
import type {
  CoBunMessage,
  CoBunToolCall,
  ModelEvent,
  TokenUsage,
} from "@cobun-oven/model-providers";
import type { ToolRegistry } from "@cobun-oven/tools";
import type { PromptCacheSlab } from "../PromptCacheSlab.js";
import type { PromptCacheRoute } from "../PromptCacheTelemetry.js";
import { eventBus } from "../../events/EventBus.js";
import picocolors from "picocolors";
import { parseSearchReplaceBlocks } from "../AgentTextTransforms.js";
import { parseTextToolCalls, parseXMLToolCalls } from "../AgentToolProtocol.js";
import type { AgentChat } from "./AgentRunPorts.js";
import type { PreparedAgentPrompt } from "./AgentPrompt.js";
import type { AgentModelPolicy, RecoveryContext } from "./AgentModelPolicy.js";

interface ModelTurnContext extends RecoveryContext {
  routing: AgentModelPolicy;
  chatModel: AgentChat;
  signal: AbortSignal;
  toolRegistry: Pick<ToolRegistry, "get">;
  finalResponseOnlyReason: string | null;
  emitCacheTelemetry(slab: PromptCacheSlab, usage: TokenUsage, route: PromptCacheRoute): void;
}

export interface ProposedToolBatch {
  assistantMsg: CoBunMessage;
  toolCallsToExecute: CoBunToolCall[];
  toolCallProtocolErrors: Map<string, string>;
  toolCatalog: AgentToolCatalog;
  vision: boolean;
  testCommand?: string;
}
type ModelTurnResult = { kind: "retry" } | { kind: "interrupted" } | { kind: "aborted" } | {
  kind: "reply";
  signal: AbortSignal;
  batch: ProposedToolBatch;
};

/** Normalize legacy calls and report protocol failures before persisting a provider-valid exchange. */
function normalizeCalls(
  host: Pick<
    ModelTurnContext,
    "interaction" | "sessionManager" | "toolRegistry" | "finalResponseOnlyReason"
  >,
  { capabilities, toolCatalog }: PreparedAgentPrompt,
  responseText: string,
  toolCallsToExecute: CoBunToolCall[],
) {
  const toolCallProtocolErrors = new Map<string, string>();
  // Plain assistant text never acquires execution semantics when the
  // selected model supports native tools. Text recovery is retained only
  // for explicitly tool-incapable local/legacy transports.
  if (
    toolCallsToExecute.length === 0
    && responseText
    && !capabilities.toolCalls
    && !host.finalResponseOnlyReason
  ) {
    const xmlToolCalls = parseXMLToolCalls(responseText);
    const textToolCalls = xmlToolCalls.length > 0
      ? []
      : parseTextToolCalls(
        responseText,
        (name) => host.toolRegistry.get(name) !== undefined,
      );
    if (xmlToolCalls.length > 0) {
      toolCallsToExecute.push(...xmlToolCalls);
    } else if (textToolCalls.length > 0) {
      toolCallsToExecute.push(...textToolCalls);
      host.sessionManager.logEvent("text_tool_call_recovered", {
        count: textToolCalls.length,
        tools: textToolCalls.map((toolCall) => toolCall.name),
      });
    } else {
      const srBlocks = parseSearchReplaceBlocks(responseText);
      let idCounter = 1;
      for (const block of srBlocks) {
        toolCallsToExecute.push({
          id: `sr_call_${idCounter++}_${Date.now()}`,
          name: "edit_file",
          arguments: JSON.stringify({
            path: block.filePath,
            oldText: block.oldText,
            newText: block.newText,
          }),
        });
      }
    }
  }

  if (toolCallsToExecute.length > 1) {
    const seenToolCallIds = new Set<string>();
    const uniqueToolCalls: CoBunToolCall[] = [];
    for (const toolCall of toolCallsToExecute) {
      if (seenToolCallIds.has(toolCall.id)) {
        const message = `Ignored duplicate tool call id "${toolCall.id}" from the model response.`;
        host.interaction.showText(picocolors.yellow(`⚠ ${message}`));
        host.sessionManager.logEvent("duplicate_tool_call_ignored", {
          toolCallId: toolCall.id,
          toolName: toolCall.name,
        });
        continue;
      }
      seenToolCallIds.add(toolCall.id);
      uniqueToolCalls.push(toolCall);
    }
    toolCallsToExecute.splice(
      0,
      toolCallsToExecute.length,
      ...uniqueToolCalls,
    );
  }

  for (const toolCall of toolCallsToExecute) {
    const rejection = toolCatalog.rejection(toolCall.name);
    if (rejection) toolCallProtocolErrors.set(toolCall.id, rejection);
    try {
      JSON.parse(toolCall.arguments);
    } catch (error: unknown) {
      toolCallProtocolErrors.set(
        toolCall.id,
        `Tool input JSON parse failed: ${safeAgentLoopErrorMessage(error)}`,
      );
      // Keep persisted/provider history protocol-valid. The original
      // parse failure is returned as this call's tool result below.
      toolCall.arguments = "{}";
    }
  }

  return toolCallProtocolErrors;
}

/** Stream one reply. Only a committed, uninterrupted proposal can reach tool dispatch. */
export async function runAgentModelTurn(
  host: ModelTurnContext,
  prompt: PreparedAgentPrompt,
): Promise<ModelTurnResult> {
  const { input, cacheSlab, capabilities, toolCatalog, testCommand } = prompt;
  const { model: activeModel, messages } = input;
  const { signal } = host;
  const direct = prompt.directMedia;
  if (!direct)
    eventBus.emitEvent("model_request", {
      model: activeModel,
      messages: messages.map((m) => ({
        role: m.role,
        content: omitRedactedThinking(m.content),
      })),
    });

  const draft = AgentReplyDraft.begin(
    host.sessionManager,
    host.state.sessionId,
    activeModel,
    host.state.history.at(-1),
  );
  let finalUsage: TokenUsage | undefined;
  let responseObserved = false;

  let metadata: Extract<ModelEvent, { type: "response_metadata" }> | undefined;
  const toolCallsToExecute: CoBunToolCall[] = [];
  const interrupt = () => draft.interrupt(host.state.history, {
    aborted: true,
    ...(metadata?.providerRequestId ? { providerRequestId: metadata.providerRequestId } : {}),
  });
  try {
    if (direct) {
      toolCallsToExecute.push({
        id: "call_" + crypto.randomUUID().replaceAll("-", ""),
        name: direct.name,
        arguments: JSON.stringify(direct.input),
      });
    }
    const stream = direct ? [] : host.chatModel({ ...input, abortSignal: signal }, usage => {
      finalUsage = usage;
    });
    for await (const event of stream) {
      responseObserved ||= isModelResponseEvidence(event);
      host.interaction.progress?.stop();
      if (event.type === "response_metadata") {
        metadata = event;
        host.sessionManager.logEvent("provider_response_identity", {
          provider: host.provider.id,
          requestedModel: event.requestedModel,
          resolvedModel: event.resolvedModel || null,
          providerRequestId: event.providerRequestId || null,
          apiFormat: event.apiFormat || null,
          modelVersion: event.modelVersion || null,
          apiFormatFallback: event.apiFormatFallback || null,
        });
      } else if (event.type === "output_started") {
        eventBus.emitEvent("model_output_started", {});
      } else if (event.type === "text_delta") {
        draft.append(event);
        eventBus.emitEvent("model_delta", { text: event.text });
      } else if (event.type === "thinking_delta") {
        draft.append(event);
        if (event.text) {
          eventBus.emitEvent("thinking_delta", { text: event.text });
        }
      } else if (event.type === "redacted_thinking") {
        draft.noteRedactedThinking(event);
      } else if (event.type === "tool_call") {
        draft.noteTool(event);
        toolCallsToExecute.push(event.toolCall);
      } else if (event.type === "error") {
        throw event.error;
      }
    }
  } catch (chatError: unknown) {
    if (chatError instanceof AgentLoopExecutionError) throw chatError;

    if (!signal.aborted) {
      if (chatError instanceof Error && chatError.name === "AbortError") {
        interrupt();
        return { kind: "aborted" };
      }
      await host.routing.recover(host, chatError, {
        activeModel,
        signal,
        draft,
        responseObserved,
        providerRequestId: metadata?.providerRequestId,
      });
      return { kind: "retry" };
    }
  } finally {
    draft.close();
    host.interaction.progress?.stop();
    if (capabilities.promptCaching && finalUsage)
      host.emitCacheTelemetry(cacheSlab, finalUsage, {
        apiFormat: metadata?.apiFormat,
        resolvedModel: metadata?.resolvedModel,
        modelVersion: metadata?.modelVersion,
      });
  }
  const {
    resolvedModel,
    providerRequestId,
    apiFormat,
    modelVersion,
    apiFormatFallback,
    anthropicPrefixRecovery,
  } = metadata ?? {};
  const { text: responseText, thinking: thinkingText } = draft;
  // A cancelled stream can still end normally or contain proposed calls.
  if (signal.aborted) {
    interrupt();
    return { kind: "interrupted" };
  }
  host.routing.resetRetries();
  const toolCallProtocolErrors = normalizeCalls(host, prompt, responseText, toolCallsToExecute);
  if (!direct)
    eventBus.emitEvent("model_response", {
      model: activeModel,
      requestedModel: activeModel,
      resolvedModel,
      providerRequestId,
      apiFormat,
      modelVersion,
      apiFormatFallback,
      text: responseText || undefined,
      reasoning_content: thinkingText || undefined,
      usage: finalUsage,
      toolCalls: toolCallsToExecute.length > 0 ? toolCallsToExecute : undefined,
    });

  if (signal.aborted) {
    interrupt();
    return { kind: "interrupted" };
  }
  if (!responseText.trim() && !toolCallsToExecute.length) {
    draft.interrupt(host.state.history, providerRequestId ? { providerRequestId } : {});
    throw new AgentLoopExecutionError(
      "provider_error",
      "The model finished without an answer or tool calls.",
    );
  }
  // Persist the initial dispatch boundary before the transcript can expose this batch.
  if (toolCallsToExecute.length)
    host.sessionManager.setRunState("running", "tool_batch_prepared", {
      attempt: host.state.attemptCount,
      toolDispatch: { messageId: draft.messageId },
    });
  const assistantMsg = draft.commit(
    host.state.history,
    direct ? { kind: "media_request" } : {
      requestedModel: activeModel,
      resolvedModel: resolvedModel || activeModel,
      ...(providerRequestId ? { providerRequestId } : {}),
      ...(apiFormat ? { apiFormat } : {}),
      ...(modelVersion ? { modelVersion } : {}),
      ...(apiFormatFallback ? { apiFormatFallback } : {}),
      ...(anthropicPrefixRecovery ? { anthropicPrefixRecovery } : {}),
    },
    toolCallsToExecute,
  );

  if (responseText) {
    if (toolCallsToExecute.length > 0) {
      host.interaction.showText(
        host.interaction.formatThought?.(responseText) || responseText,
      );
    } else {
      host.interaction.showText(
        `\nCoBun: ${host.interaction.formatMarkdown?.(responseText) || responseText}`,
      );
    }
  }

  return {
    kind: "reply",
    signal,
    batch: {
      assistantMsg,
      toolCallsToExecute,
      toolCallProtocolErrors,
      toolCatalog,
      vision: capabilities.vision,
      testCommand,
    },
  };
}
