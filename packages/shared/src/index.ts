/** Ordered catalog vocabulary. Individual models expose only their advertised subset. */
export const REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
] as const;

/** AI Studio has a single global endpoint, independent of Vertex AI projects. */
export const AI_STUDIO_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const AI_STUDIO_OPENAI_BASE = AI_STUDIO_BASE + "/openai";
export { vertexOpenAIBase } from "./vertex.js";
export { stableFileIdentity } from "./stableFileIdentity.js";
export { identifierWords } from "./contextKernel.js";
export * from "./cleanup.js";
export * from "./errors.js";
export * from "./result.js";
export * from "./ids.js";
export * from "./taskPlan.js";
export * from "./paths.js";
export * from "./tokens.js";
export * from "./contextTerms.js";
export * from "./redaction.js";
export * from "./externalError.js";
export * from "./truncator.js";
export * from "./version.js";
export * from "./childProcess.js";
export * from "./privateStorage.js";
export * from "./skillName.js";
export * from "./httpResponse.js";
export * from "./canonicalJson.js";
export * from "./migrations.js";
export * from "./findMatchingPaths.js";
export * from "./dataPaths.js";
export * from "./ownedProcess.js";

export * from "./indexCachePath.js";
export * from "./symbolReferences.js";
export {
  localWriterPath,
  withLocalFileWrite,
  withLocalStateWrite,
  retryLocalStateWrite,
  tryAcquireLocalLock,
  tryAcquireLocalWriterLock,
} from "./localWriterLock.js";
export * from "./backgroundTaskRecord.js";
export * from "./workspaceCommandFence.js";
export * from "./protectedPaths.js";

export * from "./MediaIdentity.js";
