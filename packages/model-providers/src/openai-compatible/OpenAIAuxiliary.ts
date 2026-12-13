import { z } from "zod";
import {
  resolveOfficialDeepSeekRequestModel,
  isOfficialDeepSeekApi,
} from "../deepseek/DeepSeekV4.js";
import {
  modelFinishReasonError,
  providerJsonResponseError,
  ProviderError,
} from "../transport/ProviderErrors.js";
import {
  readProviderJsonResponse,
  providerEndpoint,
  postProviderJson,
  providerSignal,
} from "../transport/ProviderHttp.js";
import {
  type ModelProvider,
  type ModelEmbeddingOptions,
  type ProviderRuntimeOptions,
} from "../types.js";
import { ProviderCollectionIndexSchema } from "./OpenAIChatProtocol.js";

const OpenAIEmbeddingResponseSchema = z.object({
  data: z
    .array(
      z.object({
        index: ProviderCollectionIndexSchema.optional(),
        embedding: z.array(z.number().finite()).min(1).max(32_768),
      }),
    )
    .max(1000),
});

const OpenAICompletionResponseSchema = z.object({
  choices: z
    .array(
      z
        .object({
          text: z.string(),
          finish_reason: z.string().nullable().optional(),
        })
        .passthrough(),
    )
    .max(100),
});

interface OpenAICompletionRequestBody {
  model: string;
  prompt: string;
  max_tokens: number;
  temperature: number;
  stop: string[];
  suffix?: string;
}

export interface AuxiliaryEndpoint {
  baseUrl: string;
  runtime: ProviderRuntimeOptions;
  key?: string;
  headers: Record<string, string>;
}

/** Preserve input order and reject partial or dimensionally inconsistent vectors. */
export async function embedBatch(
  endpoint: AuxiliaryEndpoint,
  texts: string[],
  options?: ModelEmbeddingOptions,
) {
  const { baseUrl, runtime, key, headers } = endpoint;
  const signal = providerSignal(options?.abortSignal, runtime.totalTimeoutMs);
  signal?.throwIfAborted();
  if (texts.length === 0) return [];
  if (texts.length > 1000)
    throw new ProviderError(
      "INVALID_REQUEST",
      "An embedding batch can contain at most 1,000 inputs.",
    );
  if (isOfficialDeepSeekApi(baseUrl)) {
    throw new Error(
      "The official DeepSeek API does not provide an embeddings endpoint. Configure a separate embedding provider or use lexical retrieval.",
    );
  }
  const model = options?.model || "text-embedding-3-small";

  const response = await postProviderJson({
    url: providerEndpoint(baseUrl, "/v1/embeddings"),
    label: "Embedding provider",
    headers,
    body: JSON.stringify({ input: texts, model }),
    runtime,
    signal,
    key,
    retries: runtime.maxRetries ?? 2,
  });
  try {
    const { data } = OpenAIEmbeddingResponseSchema.parse(
      await readProviderJsonResponse(response, runtime.streamTimeoutMs, signal),
    );
    signal?.throwIfAborted();
    const dimension = data[0]?.embedding.length;
    if (data.length !== texts.length || data.some(item => item.embedding.length !== dimension))
      throw Error("Embedding batch size or dimensions did not match.");
    // Some compatible servers omit every index and return input order.
    if (data.every(item => item.index === undefined)) return data.map(item => item.embedding);
    const ordered: number[][] = Array.from({ length: texts.length });
    for (const { index, embedding } of data) {
      if (index === undefined || index >= ordered.length || ordered[index] !== undefined)
        throw Error("Embedding indices did not uniquely identify each input.");
      ordered[index] = embedding;
    }
    return ordered;
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === "TimeoutError"))
      throw providerJsonResponseError("Embedding provider", error, [key], signal);
    throw new ProviderError(
      "MALFORMED_RESPONSE",
      "Embedding provider returned an invalid batch.",
    );
  }
}

export type CompletionOptions = Parameters<NonNullable<ModelProvider["complete"]>>[1];
/** Complete a prefix with the optional official fill-in-the-middle suffix. */
export async function completeText(
  endpoint: AuxiliaryEndpoint,
  prompt: string,
  options?: CompletionOptions,
) {
  const { baseUrl, runtime, key, headers } = endpoint;
  const signal = providerSignal(options?.abortSignal, runtime.totalTimeoutMs);
  signal?.throwIfAborted();
  const isOfficialDeepSeek = isOfficialDeepSeekApi(baseUrl);
  let url = providerEndpoint(baseUrl, "/v1/completions");
  const requestedMaxTokens = options?.maxTokens ?? 64;
  if (!Number.isFinite(requestedMaxTokens)) {
    throw new Error("Completion maxTokens must be a finite number.");
  }
  const bodyData: OpenAICompletionRequestBody = {
    model: options?.model || "qwen2.5-coder:1.5b",
    prompt: prompt,
    max_tokens: requestedMaxTokens,
    temperature: 0.0,
    stop: options?.stop || [],
  };

  if (isOfficialDeepSeek) {
    bodyData.max_tokens = Math.max(
      1,
      Math.min(4096, Math.floor(bodyData.max_tokens)),
    );
    // Official DeepSeek FIM uses base_url=https://api.deepseek.com/beta.
    const betaUrl = new URL(baseUrl);
    betaUrl.pathname = "/beta/completions";
    betaUrl.search = "";
    betaUrl.hash = "";
    url = betaUrl.toString();

    if (options?.suffix !== undefined) {
      bodyData.prompt = prompt;
      bodyData.suffix = options.suffix;
    }
    bodyData.model = resolveOfficialDeepSeekRequestModel(options?.model);
  }

  const response = await postProviderJson({
    url,
    label: "Completion provider",
    headers,
    body: JSON.stringify(bodyData),
    runtime,
    signal,
    key,
    retries: runtime.maxRetries ?? 2,
  });
  let data: z.infer<typeof OpenAICompletionResponseSchema>;
  try {
    data = OpenAICompletionResponseSchema.parse(
      await readProviderJsonResponse(response, runtime.streamTimeoutMs, signal),
    );
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === "TimeoutError"))
      throw providerJsonResponseError("Completion provider", error, [key], signal);
    throw new ProviderError(
      "MALFORMED_RESPONSE",
      "Completion provider returned an invalid response.",
      { delivery: "uncertain" },
    );
  }
  const choice = data.choices[0];
  if (!choice) {
    throw new Error("Completion provider returned no completion choice.");
  }
  if (isOfficialDeepSeek && !choice.finish_reason) {
    throw new Error("DeepSeek FIM response did not include a finish reason.");
  }
  const finishError = modelFinishReasonError(choice.finish_reason);
  if (finishError) throw finishError;
  return choice.text;
}
