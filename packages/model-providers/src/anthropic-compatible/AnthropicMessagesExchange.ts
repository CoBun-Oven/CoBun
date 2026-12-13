import { deepSeekImageFileId } from "../deepseek/DeepSeekImageFiles.js";
import { serializeDeepSeekRequest } from "../deepseek/DeepSeekRequestPolicy.js";
import { postProviderJson } from "../transport/ProviderHttp.js";
import {
  type ModelChatInput,
  type ProviderRuntimeOptions,
  type ClaudeThinkingPrefixRecovery,
} from "../types.js";
import { type MessagesRequest } from "./AnthropicMessagesRequest.js";
import {
  CLAUDE_THINKING_BINDING_BETA,
  matchClaudePrefixError,
  priorClaudePrefixMismatch,
  removeStaleClaudeThinking,
} from "./ClaudeThinkingReplay.js";

/** Retry only an identified pre-inference prefix mismatch. A repaired request gets no HTTP retries. */
export async function sendMessagesRequest(
  request: MessagesRequest,
  input: ModelChatInput,
  runtime: ProviderRuntimeOptions,
  url: string,
  key: string,
  official: boolean,
  baseHeaders: Record<string, string>,
) {
  const { body, checkPrefix, deepSeekSemantics } = request;
  const adaptiveBinding = Boolean(
    checkPrefix && (!body.thinking || body.thinking.type === "adaptive"),
  );
  let prefixRecovery: ClaudeThinkingPrefixRecovery | undefined;
  const configuredBinding = body.thinking?.block_binding?.prefix_mismatch_behavior;
  let enableBindingBeta = false;
  const bindPrefix = (mode: "error" | "drop_block") => {
    body.thinking = {
      ...body.thinking,
      type: "adaptive",
      block_binding: { prefix_mismatch_behavior: mode },
    };
    enableBindingBeta = true;
  };
  if (checkPrefix) {
    const previousMismatch = priorClaudePrefixMismatch(input.messages, body.messages);
    if (adaptiveBinding) {
      bindPrefix(configuredBinding ?? (previousMismatch ? "drop_block" : "error"));
    } else if (previousMismatch) {
      body.messages = removeStaleClaudeThinking(body.messages, previousMismatch);
    }
    if (previousMismatch && configuredBinding !== "error")
      prefixRecovery = { blockFingerprint: previousMismatch.blockFingerprint };
  }

  const send = (retries: number, onRejection?: (status: number, detail: string) => void) => {
    const headers = { ...baseHeaders };
    if (enableBindingBeta) {
      const betas = new Set<string>();
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() !== "anthropic-beta") continue;
        for (const flag of headers[name].split(",")) {
          if (flag.trim()) betas.add(flag.trim());
        }
        delete headers[name];
      }
      betas.add(CLAUDE_THINKING_BINDING_BETA);
      headers["anthropic-beta"] = [...betas].join(",");
    }

    if (
      deepSeekSemantics
      && input.messages.some(message => message.content.some(block => deepSeekImageFileId(block)))
    ) {
      headers["anthropic-beta"] = "files-api-2025-04-14";
    }
    return postProviderJson({
      url,
      label: deepSeekSemantics ? "DeepSeek Anthropic" : "Anthropic-compatible",
      runtime,
      headers: { ...headers, Accept: body.stream ? "text/event-stream" : "application/json" },
      signal: input.abortSignal,
      body: deepSeekSemantics ? serializeDeepSeekRequest(body) : JSON.stringify(body),
      retries,
      key,
      onRejection,
    });
  };
  let invalid: ReturnType<typeof matchClaudePrefixError>;
  let response: Response;
  try {
    response = await send(
      input.retryBudget ?? runtime.maxRetries ?? (official ? 0 : 2),
      (status, detail) => {
        if (
          checkPrefix && status === 400 && configuredBinding !== "error"
          && body.thinking?.block_binding?.prefix_mismatch_behavior !== "drop_block"
        )
          invalid = matchClaudePrefixError(detail, body.messages);
      },
    );
  } catch (error) {
    if (!invalid || input.abortSignal?.aborted) throw error;
    if (adaptiveBinding) bindPrefix("drop_block");
    else body.messages = removeStaleClaudeThinking(body.messages, invalid);
    response = await send(0);
    prefixRecovery = { blockFingerprint: invalid.blockFingerprint };
  }
  return { response, prefixRecovery };
}
