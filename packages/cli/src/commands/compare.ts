import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { Command } from "commander";
import { ConfigLoader } from "@cobun-oven/config";
import { comparisonPlan, comparisonName as name } from "../runtime/comparison/ComparisonPlan.js";
import { compareModels } from "../runtime/comparison/ModelComparison.js";
import { comparisonWorker } from "../runtime/comparison/ComparisonWorker.js";
import { comparisonReport } from "../runtime/comparison/ComparisonReport.js";

const schema = z.object({
  provider: name,
  models: z.string().transform(value => value.split(",")).pipe(z.array(name).min(2).max(3)),
  budget: z.coerce.number().min(0.001).max(1000),
  run: z.boolean().default(false),
  edits: z.boolean().default(false),
});
/** Estimate a common reference workload. Only an explicit run can contact a provider. */
export function registerComparison(program: Command) {
  program.command("compare <prompt>").description(
    "compare two or three isolated model responses (estimate unless --run)",
  )
    .requiredOption("--provider <name>", "configured provider")
    .requiredOption("--models <list>", "comma-separated model IDs")
    .requiredOption("--budget <usd>", "total USD cap, split evenly")
    .option("--run", "send the task to each selected model")
    .option("--edits", "allow file edits in candidate checkouts under existing project permissions")
    .action(async (text: string, opts: unknown) => {
      const prompt = z.string().trim().min(1).max(100000).parse(text);
      const { models, provider, budget, run, edits } = schema.parse(opts);
      const root = process.cwd();
      const config = ConfigLoader.loadSync(root);
      const { per, estimate } = comparisonPlan(config, { provider, models, budget, edits });
      console.log(
        models.join(" · ") + "\n8k input + 2k output per model ≈ $" + estimate.toFixed(5)
          + " total · cap $" + (per * models.length).toFixed(5),
      );
      if (
        edits && (config.permissions.requireApprovalForWrite || config.permissions.mode !== "auto")
      )
        console.log(
          "Write approvals are interactive. Under these permissions expect answers only.",
        );
      if (!run) {
        console.log("Estimate only. Add --run to start.");
        return;
      }
      const report = comparisonReport(
        root,
        randomUUID(),
        models,
        /^zh/i.test(config.language),
        edits,
      );
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      try {
        const results = await compareModels(
          root,
          models,
          (model, ref) =>
            comparisonWorker(root, provider, model, prompt, ref, per, edits, controller.signal),
          report.save,
          controller.signal,
        );
        for (const result of results)
          console.log(
            (result.status === "completed" ? "✔ " : "✖ ") + result.model + " · " + result.status
              + (edits && !result.changes.length ? " · no changes" : ""),
          );
        console.log(pathToFileURL(report.path).href);
        if (results.some(r => r.status !== "completed")) process.exitCode = 1;
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    });
}
