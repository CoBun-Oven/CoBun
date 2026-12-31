import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { resolveModelCanonicalName } from "@cobun-oven/model-providers";
import { compileProtectedPaths, redactSecrets } from "@cobun-oven/shared";
import type { ComparisonSnapshot } from "../../workspace-protocol/Comparison.js";
import { getProviderModelCandidates, formatModelOptionLabel } from "../ModelCatalog.js";
import {
  comparisonChoice,
  comparisonName,
  comparisonPlan,
  referenceCost,
} from "../comparison/ComparisonPlan.js";
import { comparisonWorker } from "../comparison/ComparisonWorker.js";
import { compareModels } from "../comparison/ModelComparison.js";
import { comparisonReport } from "../comparison/ComparisonReport.js";
import { lastComparison, comparisonIndex } from "../comparison/ComparisonHistory.js";
import { canApplyProposal, applyProposal } from "../comparison/ComparisonChanges.js";
import type { WebUiOptions } from "./WebUiContracts.js";

const sessionId = z.string().min(1).max(256);
const request = z.discriminatedUnion("action", [
  z.strictObject({
    sessionId,
    action: z.literal("read"),
    observed: z.strictObject({ id: z.uuid(), count: z.number().int().min(0).max(3) }).optional(),
  }),
  z.strictObject({
    sessionId,
    action: z.literal("retry"),
    id: z.uuid(),
    parent: z.uuid(),
    revision: z.string().length(64),
    index: z.number().int().min(0).max(2),
  }),
  z.strictObject({
    sessionId,
    action: z.enum(["apply", "undo"]),
    id: z.uuid(),
    changeRevision: z.uuid(),
    index: z.number().int().min(0).max(2),
  }),
  z.strictObject({ sessionId, action: z.literal("stop"), id: z.uuid() }),
  z.strictObject({
    sessionId,
    action: z.literal("start"),
    id: z.uuid(),
    revision: z.string().length(64),
    prompt: z.string().trim().min(1).max(16000),
    ...comparisonChoice.shape,
  }),
]);
type Job = {
  initial: ComparisonSnapshot;
  baseline?: string;
  source: { provider: string; prompt: string; budget: number };
  owner: string;
  controller: AbortController;
  done: Promise<void>;
  view: NonNullable<ComparisonSnapshot["run"]>;
};

function catalog(options: WebUiOptions, previous?: string): ComparisonSnapshot {
  const { config, cwd } = options;
  const provider = config.provider.default;
  const seen = new Set<string>();
  const choices: ComparisonSnapshot["choices"] = [];
  for (const id of getProviderModelCandidates(config, provider)) {
    const key = resolveModelCanonicalName(id);
    const estimate = referenceCost(config, id);
    if (estimate === undefined || seen.has(key) || !comparisonName.safeParse(id).success) continue;
    seen.add(key);
    const label = id === "deepseek-flash"
      ? "DeepSeek Flash"
      : id === "deepseek-v4-pro"
      ? "DeepSeek V4 Pro"
      : formatModelOptionLabel(id);
    choices.push({ id, label, estimate });
  }
  const canEdit = config.permissions.mode === "auto" && !config.permissions.requireApprovalForWrite;
  const limit = Math.min(1000, config.budgetLimit);
  const revision = createHash("sha256").update(
    JSON.stringify([cwd, provider, choices, canEdit, limit, previous]),
  ).digest("hex");
  return {
    revision,
    provider,
    canEdit,
    choices,
    limit,
    git: new WorktreeManager(cwd).hasComparisonBaseline(),
  };
}

/** One comparison per runtime. A reload observes the same run, never repeats a paid request. */
export class WebUiComparison {
  private job?: Job;
  private readonly epoch = randomUUID();
  get active() {
    return !!this.job?.view.running;
  }
  async stop() {
    const job = this.job;
    if (!job?.view.running) return;
    job.view.stopping = true;
    job.controller.abort();
    await job.done;
  }
  handle(
    options: WebUiOptions,
    body: unknown,
    scope: string,
    blocked: boolean,
  ): ComparisonSnapshot {
    const input = request.parse(body);
    if (options.workspaceMode !== "task" || input.sessionId !== options.loop?.getSessionId?.())
      throw Error("Task changed.");
    const owner = JSON.stringify([scope, options.cwd, input.sessionId]);
    const previous = this.job?.owner === owner ? this.job : undefined;
    if (
      input.action === "read" && previous?.view.running && input.observed?.id === previous.view.id
      && input.observed.count === previous.view.results.filter(Boolean).length
    ) {
      return { ...previous.initial, unchanged: true };
    }
    const { cwd, config } = options;
    const snapshot = catalog(options, this.epoch + owner + (previous?.view.id ?? ""));
    if (input.action === "stop") {
      if (!previous || previous.view.id !== input.id) throw Error("Comparison changed.");
      void this.stop();
    }
    if (input.action === "apply" || input.action === "undo") {
      const view = previous?.view, undo = input.action === "undo";
      const r = view?.results[input.index];
      if (
        !previous?.baseline || !view || !r || blocked || this.active || !snapshot.git
        || !snapshot.canEdit || !view.edits || view.id !== input.id
        || view.changeRevision !== input.changeRevision
        || (undo ? view.applied !== input.index : view.applied !== undefined)
        || !view.applicable?.includes(input.index)
      ) throw Error("Review the changes again.");
      const protectedFile = compileProtectedPaths(config.permissions.protectedPaths);
      if (r.changes.some(c => protectedFile(c.file))) throw Error("Protected file.");
      applyProposal(cwd, previous.baseline, r, undo);
      view.applied = undo ? undefined : input.index;
      view.changeRevision = randomUUID();
    }
    if (input.action !== "start" && input.action !== "retry") {
      snapshot.run = previous?.view
        ?? (input.action === "read" && !this.active
          ? lastComparison(cwd, input.sessionId)
          : undefined);
      return snapshot;
    }
    if (previous?.view.id === input.id) return { ...snapshot, run: previous.view };
    const retry = input.action === "retry" ? input : undefined;
    if (
      retry && (!previous?.baseline || previous.view.stale || retry.parent !== previous.view.id
        || previous.view.applied !== undefined || !previous.view.results[retry.index]
        || previous.view.results[retry.index]?.status === "completed")
    ) throw Error("Proposal changed.");
    const { provider, prompt, budget } = input.action === "start" ? input : previous!.source;
    const { models, edits } = input.action === "start" ? input : previous!.view;
    if (
      blocked || this.active || !snapshot.git || snapshot.revision !== input.revision
      || provider !== snapshot.provider
      || models.some(model => !snapshot.choices.some(c => c.id === model))
      || (edits && !snapshot.canEdit)
    ) throw Error("Review this comparison again.");
    const { per } = comparisonPlan(config, { provider, models, budget, edits });
    if (retry && per !== previous?.view.retryBudget) throw Error("Budget changed.");
    const reportId = randomUUID();
    const report = comparisonReport(cwd, reportId, models, /^zh/i.test(config.language), edits);
    const controller = new AbortController();
    const worker = options.comparisonWorker ?? comparisonWorker;
    const entry = fileURLToPath(new URL("./index.js", import.meta.url));
    const view: Job["view"] = {
      id: input.id,
      running: true,
      stopping: false,
      failed: false,
      prompt: redactSecrets(prompt),
      models,
      edits,
      retryBudget: per,
      results: retry ? [...previous!.view.results] : models.map(() => null),
    };
    const job: Job = {
      owner,
      controller,
      view,
      initial: { ...snapshot },
      source: { provider, prompt, budget },
      done: Promise.resolve(),
    };
    const update = comparisonIndex(cwd, input.sessionId, reportId, view);
    function saveIndex(index?: number) {
      try {
        update(index);
      } catch {
        view.saveFailed = true;
      }
    }
    const selected = retry ? [models[retry.index]] : models;
    if (retry) view.results[retry.index] = null;
    const done = compareModels(
      cwd,
      selected,
      (model, ref) =>
        worker(cwd, provider, model, prompt, ref, per, edits, controller.signal, entry),
      (slot, result) => {
        const i = retry?.index ?? slot;
        report.save(i, result);
        view.results[i] = result;
        saveIndex(i);
      },
      controller.signal,
      baseline => {
        if (retry && baseline !== previous?.baseline) {
          view.stale = true;
          throw Error("Project changed.");
        }
        job.baseline = baseline;
        if (retry) {
          for (const [i, result] of view.results.entries())
            if (result) {
              report.save(i, result);
              saveIndex(i);
            }
        }
      },
    );
    job.done = done.then(() => {}, () => {
      view.failed = true;
      if (retry && !view.results[retry.index])
        view.results[retry.index] = previous!.view.results[retry.index];
    }).finally(() => {
      view.running = false;
      view.stopping = false;
      if (job.baseline) {
        const protectedFile = compileProtectedPaths(config.permissions.protectedPaths);
        view.applicable = edits
          ? view.results.flatMap((r, i) =>
            r && canApplyProposal(r) && !r.changes.some(c => protectedFile(c.file)) ? [i] : []
          )
          : [];
        view.changeRevision = randomUUID();
        saveIndex();
      }
    });
    this.job = job;
    snapshot.run = view;
    return snapshot;
  }
}
