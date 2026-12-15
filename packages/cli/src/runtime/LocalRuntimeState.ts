import { z } from "zod";
import { MAX_AGENT_MAX_ITERATIONS, CoBunLanguageSchema } from "@cobun-oven/config";
import {
  withLocalStateWrite,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";

const LOCAL_RUNTIME_STATE_MAX_BYTES = 1_048_576;

const LocalSkillsStateSchema = z.object({
  enabled: z.boolean().optional(),
  activation: z.enum(["auto", "explicit"]).optional(),
  maxActive: z.number().int().min(0).max(8).optional(),
  disabled: z.array(z.string().min(1).max(128)).max(1_000).optional(),
});

const WebUiPortSchema = z.number().int().min(1024).max(65535);

export const LocalRuntimeStateSchema = z.object({
  webUiPort: WebUiPortSchema.optional().catch(undefined),
  webUiPorts: z.array(WebUiPortSchema).max(64512).optional().catch(undefined),
  lastSessionId: z.string().min(1).max(1_000).optional(),
  lastProvider: z.string().min(1).max(256).optional(),
  lastModel: z.string().max(512).optional(),
  lastModelManual: z.boolean().optional(),
  language: CoBunLanguageSchema.optional(),
  chatSearch: z.object({
    enabled: z.boolean().optional(),
    provider: z.enum(["auto", "searxng", "tavily", "bing", "duckduckgo", "deepseek"]).optional(),
    maxResults: z.number().int().min(1).max(20).optional(),
  }).optional(),
  permissionRevision: z.string().uuid().optional(),
  permissionMode: z.enum(["strict", "normal", "auto", "plan"]).optional(),
  agentMaxIterations: z
    .number()
    .int()
    .min(1)
    .max(MAX_AGENT_MAX_ITERATIONS)
    .optional(),
  agentProfile: z
    .string()
    .max(64)
    .regex(/^$|^[a-z0-9][a-z0-9-]*$/)
    .optional(),
  skills: LocalSkillsStateSchema.optional(),
});

export type LocalRuntimeState = z.infer<typeof LocalRuntimeStateSchema>;

/** Read bounded, validated project-local UI state without following symlinks. */
export function readLocalRuntimeState(cwd: string): LocalRuntimeState {
  try {
    const statePath = resolveSafePath(cwd, ".cobun/state.json");
    const raw = readBoundedRegularFile(
      statePath,
      LOCAL_RUNTIME_STATE_MAX_BYTES,
    );
    if (raw === undefined) return {};
    const parsed = LocalRuntimeStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/**
 * Merge and atomically replace project-local UI state.
 * Throws when the state path is unsafe or the commit cannot be completed.
 */
export function writeLocalRuntimeState(
  cwd: string,
  patch: LocalRuntimeState,
  prepareGrant?: () => void,
): void {
  withLocalStateWrite(cwd, () => {
    const statePath = resolveSafePath(cwd, ".cobun/state.json");
    const previous = readLocalRuntimeState(cwd);
    const updated = LocalRuntimeStateSchema.parse({
      ...previous,
      ...patch,
      ...(patch.skills ? { skills: { ...previous.skills, ...patch.skills } } : {}),
      ...(patch.chatSearch ? { chatSearch: { ...previous.chatSearch, ...patch.chatSearch } } : {}),
    });
    if (
      patch.lastModelManual === undefined
      && (updated.lastProvider !== previous.lastProvider
        || updated.lastModel !== previous.lastModel)
    )
      delete updated.lastModelManual;
    if (patch.permissionMode && !prepareGrant) delete updated.permissionRevision;
    // The host grant is unusable until the checkout publishes its matching revision.
    prepareGrant?.();
    replacePrivateFileAtomically(
      statePath,
      `${JSON.stringify(updated, null, 2)}\n`,
    );
  });
}
