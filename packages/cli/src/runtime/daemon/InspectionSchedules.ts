import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { DaemonTaskIdSchema, DaemonRequestError, type DaemonClient } from "@cobun-oven/daemon";
import {
  redactSecrets,
  ensurePrivateDirectory,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";

const timestamp = z.number().int().nonnegative().max(8640000000000000);
const identity = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./:+-]{0,199}$/);
const outcome = z.enum(["completed", "failed", "aborted", "canceled", "orphaned"]);
const job = z.strictObject({
  id: z.string().uuid(),
  cwd: z.string().max(4096).refine(isAbsolute),
  directory: z.string().regex(/^\d+:\d+$/),
  prompt: z.string().trim().min(1).max(8000),
  provider: identity,
  model: identity,
  next: timestamp,
  minutes: z.number().int().min(5).max(525600).optional(),
  remaining: z.number().int().min(0).max(365),
  budget: z.number().positive().max(1000),
  paused: z.boolean(),
  dispatch: timestamp.optional(),
  active: DaemonTaskIdSchema.optional(),
  last: DaemonTaskIdSchema.optional(),
  history: z.array(
    z.strictObject({ taskId: DaemonTaskIdSchema, state: outcome, endedAt: timestamp }),
  ).max(10).optional(),
  state: z.enum([
    "waiting",
    "running",
    "completed",
    "failed",
    "aborted",
    "canceled",
    "orphaned",
    "unconfirmed",
    "workspace-changed",
  ]),
});
const data = z.strictObject({ version: z.literal(1), jobs: z.array(job).max(64) });
type Job = z.infer<typeof job>;
type Client = Pick<DaemonClient, "getTask" | "submitTask" | "lookupSubmission">;

function directoryId(cwd: string) {
  const info = statSync(cwd, { bigint: true });
  if (!info.isDirectory() || realpathSync.native(cwd) !== cwd) throw Error("Workspace changed.");
  return info.dev + ":" + info.ino;
}

/** Small, private user registry. The daemon owns the only dispatcher, never a project file. */
export class InspectionSchedules {
  constructor(private readonly root: string) {}
  private read() {
    for (const path of [resolve(this.root, ".."), this.root]) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw Error("Invalid daemon state directory.");
    }
    const path = join(this.root, "inspections.json");
    if (!lstatSync(path, { throwIfNoEntry: false })) return [];
    const raw = readBoundedRegularFile(path, 4 * 1024 * 1024);
    const parsed = data.safeParse(JSON.parse(raw ?? "null"));
    if (!parsed.success) throw Error("Invalid inspection schedule registry.");
    return parsed.data.jobs;
  }
  private change(edit: (jobs: Job[]) => void) {
    this.read();
    ensurePrivateDirectory(this.root);
    const release = tryAcquireLocalWriterLock(join(this.root, "inspections.sqlite"), 1000);
    if (!release) throw Error("Inspection registry busy. Retry shortly.");
    try {
      const jobs = this.read();
      edit(jobs);
      const content = JSON.stringify(data.parse({ version: 1, jobs }));
      if (Buffer.byteLength(content) > 4 * 1024 * 1024) throw Error("Too many schedules.");
      replacePrivateFileAtomically(join(this.root, "inspections.json"), content);
    } finally {
      release();
    }
  }
  /** Never include stored instructions in list output or notification events. */
  list() {
    return this.read().map(({ prompt: _prompt, directory: _directory, ...summary }) => summary);
  }
  /** Only the matching project can see a short, redacted label. */
  project(cwd: string) {
    const directory = directoryId(cwd);
    return this.read().filter(j => j.cwd === cwd && j.directory === directory)
      .map((
        {
          id,
          prompt,
          model,
          provider,
          remaining,
          next,
          paused,
          history,
          state,
          active,
          dispatch,
          budget,
          minutes,
        },
      ) => ({
        id,
        label: redactSecrets(prompt).slice(0, 80),
        model,
        provider,
        remaining,
        next,
        paused,
        history,
        state,
        busy: !!active || dispatch !== undefined,
        budget,
        minutes,
      }));
  }
  add(
    input: Pick<
      Job,
      "prompt" | "model" | "provider" | "next" | "cwd" | "remaining" | "minutes" | "budget"
    >,
  ) {
    const cwd = realpathSync.native(input.cwd);
    if (!input.minutes && input.remaining !== 1 || input.remaining < 1)
      throw Error("Repeat runs require an interval.");
    const record = job.parse({
      ...input,
      id: randomUUID(),
      cwd,
      directory: directoryId(cwd),
      paused: false,
      state: "waiting",
    });
    // A lost HTTP response or CLI retry must not create a second billable schedule.
    let id = record.id;
    this.change(jobs => {
      const previous = jobs.find(j =>
        j.cwd === cwd && j.directory === record.directory && j.next === record.next
        && j.prompt === record.prompt && j.provider === record.provider && j.model === record.model
        && j.minutes === record.minutes && j.remaining === record.remaining
        && j.budget === record.budget
      );
      if (previous) id = previous.id;
      else jobs.push(record);
    });
    return id;
  }
  control(id: string, action: "pause" | "resume" | "remove", cwd?: string) {
    this.change(jobs => {
      const record = jobs.find(j =>
        j.id === id && (!cwd || (j.cwd === cwd && j.directory === directoryId(cwd)))
      );
      if (!record) throw Error("Schedule not found.");
      if (action === "remove") {
        if (record.active || record.dispatch !== undefined)
          throw Error("Pause first and wait for the current inspection to finish.");
        jobs.splice(jobs.indexOf(record), 1);
      } else {
        if (action === "resume" && (!record.remaining || record.state === "unconfirmed"))
          throw Error("Review the last run and create a new schedule.");
        record.paused = action === "pause";
      }
    });
  }
  /** Reserve before I/O. After a crash, only look up that occurrence, never submit it twice. */
  async tick(client: Client, now: number, notify: (id: string, state: Job["state"]) => void) {
    for (const item of this.read()) {
      if (
        !item.active && item.dispatch === undefined
        && (item.paused || !item.remaining || item.next > now)
      ) continue;
      if (item.active) {
        const result = await client.getTask(item.active).catch((error: unknown) =>
          error instanceof DaemonRequestError && error.status === 404 ? undefined : null
        );
        if (result === null) continue;
        if (!result) {
          this.change(jobs => {
            const record = jobs.find(j => j.id === item.id && j.active === item.active);
            if (record) {
              record.paused = true;
              record.state = "unconfirmed";
              delete record.active;
            }
          });
          notify(item.id, "unconfirmed");
          continue;
        }
        const state = result.state;
        if (state === "running" || state === "queued") continue;
        this.change(jobs => {
          const record = jobs.find(j => j.id === item.id && j.active === item.active);
          if (!record) return;
          record.state = state;
          record.history = [{ taskId: item.active!, state, endedAt: now }, ...record.history ?? []]
            .slice(0, 10);
          delete record.active;
          if (state !== "completed") record.paused = true;
        });
        if (state !== "completed") notify(item.id, state);
        continue;
      }
      let slot = item.dispatch;
      if (slot === undefined) {
        let valid = false;
        try {
          valid = directoryId(item.cwd) === item.directory;
        } catch { /* fail closed */ }
        this.change(jobs => {
          const record = jobs.find(j => j.id === item.id && j.next === item.next);
          if (!record || record.paused || record.active || record.dispatch !== undefined) return;
          if (!valid) {
            record.paused = true;
            record.state = "workspace-changed";
            return;
          }
          const interval = (record.minutes ?? 0) * 60000;
          slot = record.next
            + (interval ? Math.floor((now - record.next) / interval) * interval : 0);
          record.dispatch = slot;
          record.next = slot + interval;
          record.remaining--;
        });
        if (!valid) notify(item.id, "workspace-changed");
        if (slot === undefined) continue;
      }
      const request = {
        idempotencyKey: "inspect:" + item.id + ":" + slot,
        cwd: item.cwd,
        prompt: item.prompt,
        options: {
          provider: item.provider,
          model: item.model,
          inspectionBudgetUsd: item.budget,
          fullAccess: false,
          fullAccessConfirmed: false,
        },
      };
      let taskId: string | undefined;
      try {
        const response = item.dispatch === undefined
          ? await client.submitTask(request)
          : await client.lookupSubmission(request);
        taskId = response.task.id;
      } catch {
        // An ambiguous submission may already have spent money. Require explicit review.
      }
      this.change(jobs => {
        const record = jobs.find(j => j.id === item.id && j.dispatch === slot);
        if (!record) return;
        delete record.dispatch;
        if (taskId) {
          record.active = record.last = taskId;
          record.state = "running";
        } else {
          record.state = "unconfirmed";
          record.paused = true;
        }
      });
      if (!taskId) notify(item.id, "unconfirmed");
    }
  }
}
