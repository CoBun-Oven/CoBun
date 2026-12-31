import type { InspectionSnapshot } from "../../workspace-protocol/Snapshots.js";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { resolveSessionModelPrice } from "@cobun-oven/core";
import { InspectionSchedules } from "../daemon/InspectionSchedules.js";
import type { WebUiOptions } from "./WebUiContracts.js";

const sessionId = z.string().min(1).max(256);
const action = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), sessionId }),
  z.strictObject({ action: z.enum(["pause", "resume", "remove"]), id: z.uuid(), sessionId }),
  z.strictObject({
    action: z.literal("add"),
    sessionId,
    prompt: z.string().trim().min(1).max(8000),
    next: z.number().int().positive(),
    minutes: z.union([z.literal(0), z.literal(1440), z.literal(10080)]),
    runs: z.number().int().min(1).max(365),
    budget: z.number().min(0.001).max(1000),
    provider: z.string(),
    model: z.string(),
  }),
]);

/** Never accept a workspace path, arbitrary model override, or daemon address from the browser. */
export function inspectSchedules(
  options: WebUiOptions,
  body: unknown,
  root = join(homedir(), ".cobun/daemon"),
): InspectionSnapshot {
  const input = action.parse(body);
  if (options.workspaceMode !== "task" || input.sessionId !== options.loop?.getSessionId?.())
    throw Error("Workspace changed.");
  const cwd = realpathSync.native(options.cwd);
  const store = new InspectionSchedules(root);
  const provider = options.config.provider.default;
  const model = options.loop?.getModelOverride?.() || options.config.models.default;
  const priced = !!resolveSessionModelPrice(options.config.pricing, model)
    && !!options.config.providers[provider];
  if (input.action === "add") {
    if (!priced || input.provider !== provider || input.model !== model)
      throw Error("Check the active model and pricing.");
    if (input.next <= Date.now() || Boolean(input.minutes) !== (input.runs > 1))
      throw Error("Check the start time and repeat count.");
    store.add({
      cwd,
      model,
      provider,
      prompt: input.prompt,
      next: input.next,
      minutes: input.minutes || undefined,
      remaining: input.runs,
      budget: input.budget / input.runs,
    });
  } else if (input.action !== "list") store.control(input.id, input.action, cwd);
  return { ok: true, provider, model, priced, jobs: store.project(cwd) };
}
