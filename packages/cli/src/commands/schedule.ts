import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Command } from "commander";
import { DaemonClient, DaemonTokenStore } from "@cobun-oven/daemon";
import { ConfigLoader } from "@cobun-oven/config";
import { eventBus, resolveSessionModelPrice } from "@cobun-oven/core";
import { InspectionSchedules } from "../runtime/daemon/InspectionSchedules.js";
import type { DaemonMetadata } from "../runtime/daemon/LocalDaemonState.js";
import { pageText } from "../tui/FullscreenTui.js";

const fields = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  at: z.iso.datetime({ offset: true }),
  every: z.coerce.number().int().min(5).max(525600).optional(),
  runs: z.coerce.number().int().min(1).max(365).default(1),
  budget: z.coerce.number().min(0.001).max(1000),
});

/** Local-only controls. A project cannot inject a schedule into the user's daemon. */
export function registerSchedules(program: Command) {
  const store = new InspectionSchedules(join(homedir(), ".cobun/daemon"));
  const command = program.command("schedule").description(
    "manage bounded read-only inspections on the local daemon",
  );
  command.command("add <prompt>")
    .requiredOption("--at <iso>", "first run with time zone, e.g. 2027-01-01T09:00:00+08:00")
    .option("--every <minutes>", "repeat every N minutes (minimum 5)")
    .option("--runs <count>", "maximum runs including the first (1–365)")
    .requiredOption("--budget <usd>", "total USD cap divided across all runs")
    .requiredOption("--provider <name>", "configured provider")
    .requiredOption("--model <name>", "priced model")
    .action((prompt, opts) => {
      const input = fields.parse(opts);
      if (Boolean(input.every) !== (input.runs > 1))
        throw Error("Use --every and --runs together for repeat inspections.");
      const next = Date.parse(input.at);
      if (next <= Date.now()) throw Error("Choose a future start time.");
      const config = ConfigLoader.loadSync(process.cwd());
      if (
        !Object.hasOwn(config.providers, input.provider)
        || !resolveSessionModelPrice(config.pricing, input.model)
      )
        throw Error("Choose a configured provider and a model with known pricing.");
      const id = store.add({
        cwd: process.cwd(),
        prompt,
        provider: input.provider,
        model: input.model,
        next,
        minutes: input.every,
        remaining: input.runs,
        budget: input.budget / input.runs,
      });
      console.log(
        "✔ " + id + " · " + input.runs + (input.runs === 1 ? " run" : " runs") + " · up to $"
          + input.budget
          + " total. Requires a local daemon with this workspace allowed.",
      );
    });
  command.command("list").option("--json", "print machine-readable state").action(async opts => {
    const rows = store.list();
    if (opts.json) console.log(JSON.stringify(rows));
    else
      await pageText(
        rows.map(row =>
          [
            row.id,
            row.model,
            row.state,
            row.paused ? "paused" : row.remaining ? new Date(row.next).toISOString() : "done",
            row.remaining + " left",
            row.last,
          ].filter(Boolean).join(" · ")
        ).join("\n") || "No scheduled inspections.",
      );
  });
  for (const action of ["pause", "resume", "remove"] as const)
    command.command(action + " <id>").action((id: string) => {
      store.control(id, action);
      console.log("✔ " + id);
    });
}

/** Only submit through the authenticated local task API, preserving root checks and audit. */
export function startSchedulePolling(root: string, metadata: DaemonMetadata) {
  if (!["127.0.0.1", "::1", "localhost"].includes(metadata.host)) return;
  const store = new InspectionSchedules(root);
  const client = new DaemonClient({
    baseUrl: metadata.protocol + "://" + (metadata.host === "::1" ? "[::1]" : metadata.host) + ":"
      + metadata.port,
    token: new DaemonTokenStore(metadata.tokenPath).loadExisting(),
    requestTimeoutMs: 5000,
  });
  let busy: Promise<void> | undefined;
  const warn = (message: string) => eventBus.emitEvent("warning", { message });
  const poll = () => {
    if (busy) return;
    busy = store.tick(
      client,
      Date.now(),
      (id, status) =>
        warn("Inspection " + id + " paused (" + status + "). See cobun schedule list."),
    )
      .catch(() => {
        warn("Cannot check scheduled inspections. Check local daemon state.");
      })
      .finally(() => {
        busy = undefined;
      });
  };
  const timer = setInterval(poll, 10000);
  timer.unref();
  poll();
  return async () => {
    clearInterval(timer);
    await busy;
  };
}
