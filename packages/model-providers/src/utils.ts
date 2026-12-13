/** Backwards-compatible package exports. Internal callers import the owning module. */
export * from "./request/ModelCapabilities.js";
export * from "./request/ToolSchema.js";
export { fetchWithRetry, parseRetryAfterMs } from "./transport/ProviderRetry.js";
export {
  readProviderJsonResponse,
  readProviderErrorText,
  mergeSafeProviderHeaders,
} from "./transport/ProviderHttp.js";
export {
  ProviderError,
  type ProviderFailureCode,
  isProviderError,
  toError,
  sanitizeProviderErrorText,
  sanitizeProviderError,
  normalizeProviderFetchError,
  normalizeProviderStreamError,
  providerJsonResponseError,
  providerHttpError,
  modelFinishReasonError,
} from "./transport/ProviderErrors.js";
