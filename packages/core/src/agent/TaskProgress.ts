import { supportsReduction } from "./RequirementChange.js";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import { currentTaskInstructions } from "./MessageBuilder.js";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import type { SessionManager, TaskPlan, TaskPlanItem } from "@cobun-oven/session";
import type { ToolTaskPlanUpdate } from "@cobun-oven/tools";

/** Unbound plans remain user-managed session checklists. */
export function activePlan(plan: TaskPlan | undefined, instructionId: string | undefined) {
  return !plan?.binding || plan.binding.instructionId === instructionId ? plan : undefined;
}

/** Project current requirements and progress into a bounded prompt, without altering the saved plan. */
export function planContext(
  plan?: TaskPlan,
  earlierEdits?: readonly string[],
): string[] | undefined {
  if (!plan) return;
  const binding = plan.binding;
  const lines = [
    ...(binding?.purpose ? ["Scope: " + binding.purpose] : []),
    ...(binding?.constraints ?? []).map(text => "Constraint: " + text),
    ...(binding?.acceptance ?? []).map(text => "Acceptance: " + text),
  ];
  // Keep the active item and upcoming work visible even with a long completed prefix.
  const remaining = plan.items.filter(item => item.status !== "completed");
  const ordered = [
    ...remaining.filter(item => item.status === "in_progress"),
    ...remaining.filter(item => item.status === "pending"),
    ...plan.items.filter(item => item.status === "completed").reverse(),
  ];
  // Budget file declarations separately so the active item always fits, even at all limits.
  let space = 6400 - 96 - lines.reduce((n, line) => n + line.length + 1, 0);
  for (const file of binding?.deliverables ?? [])
    lines.push(
      "Required edit: " + JSON.stringify(file)
        + (earlierEdits?.includes(file) ? " (prior edit recorded, verify before rewriting)" : ""),
    );
  for (const item of ordered) {
    const line = "[" + item.status + "] " + item.text;
    if (line.length + 1 > space || lines.length >= 99) {
      lines.push(
        "Remaining plan details omitted. " + remaining.length + " of " + plan.items.length
          + " steps still open.",
      );
      break;
    }
    lines.push(line);
    space -= line.length + 1;
  }
  return lines;
}

/** Persist a model plan under the same instruction as its active verification journal. */
export function updateSessionTaskPlan(
  sessionManager: SessionManager,
  update: ToolTaskPlanUpdate,
  history: readonly CoBunMessage[],
): unknown {
  const instructionId = sessionManager.getRunJournal()?.instructionId;
  if (!instructionId) throw Error("A model plan requires an active instruction.");
  const existing = activePlan(sessionManager.getTaskPlan(), instructionId);
  const prior = existing?.binding;
  if (prior?.purpose === "execution" && update.purpose === "proposal")
    throw Error("An execution plan cannot become a proposal.");
  const deliverables = update.deliverables ?? prior?.deliverables;
  const purpose = update.purpose ?? prior?.purpose;
  if (deliverables?.length && purpose !== "execution")
    throw Error("Declare deliverables only for an execution plan.");
  const constraints = update.constraints ?? prior?.constraints;
  const acceptance = update.acceptance ?? prior?.acceptance;
  const missing = (old?: string[], next?: string[]) => old?.some(item => !next?.includes(item));
  const dropped = missing(prior?.deliverables, deliverables);
  const reduced = dropped || missing(prior?.constraints, constraints)
    || missing(prior?.acceptance, acceptance);
  const expanded = missing(deliverables, prior?.deliverables)
    || missing(constraints, prior?.constraints)
    || missing(acceptance, prior?.acceptance);
  const instructions = currentTaskInstructions(history);
  const requestId = instructions.at(-1)?.id ?? instructionId;
  if (reduced && requestId === (prior?.deliveryInstructionId ?? instructionId))
    throw Error(
      dropped
        ? "Retain the promised files unless a later user instruction changes the scope."
        : "Retain constraints and acceptance criteria unless the user changes the scope.",
    );
  if (reduced && !update.replaceRequirements)
    throw Error(
      "Send only plan for progress. To replace requirements explicitly superseded by the user, set replaceRequirements and explain the change.",
    );
  if (reduced) {
    const latest = instructions.at(-1);
    const first = latest?.content[0];
    const quote = update.supersededBy?.trim();
    const boundary = prior?.deliveryInstructionId ?? instructionId;
    // Require a complete user directive. Fragments can omit negation or context.
    if (
      !prior || !quote || !instructions.some(message => message.id === boundary)
      || latest?.metadata?.kind !== "mid_turn_interjection" || latest.content.length !== 1
      || first?.type !== "text"
      || first.text.trim() !== quote
      || !supportsReduction(quote, prior, { deliverables, constraints, acceptance })
    )
      throw Error(
        "Quote the user correction in full in supersededBy. Only explicit removals, a file replacement or an exclusive deliverable list can narrow scope. Keep unrelated requirements intact.",
      );
  }
  const binding = {
    instructionId,
    purpose,
    deliverables,
    constraints,
    acceptance,
    deliveryInstructionId: reduced || expanded ? requestId : prior?.deliveryInstructionId,
  };
  const steps = new Set(update.plan.map(item => item.step));
  const removed = reduced
    || existing?.items.some(item => item.status !== "completed" && !steps.has(item.text));
  if (removed && !update.explanation?.trim())
    throw Error("Keep unfinished items and requirements, or explain the scope change.");
  if (prior?.purpose === "execution" && existing?.items.length && !update.plan.length)
    throw Error("Do not clear an active execution plan. Record the outcome of each step.");
  const available = [...(existing?.items ?? [])];
  const now = new Date().toISOString();
  const items: TaskPlanItem[] = update.plan.map((entry) => {
    const matchIndex = available.findIndex((item) => item.text === entry.step);
    const previous = matchIndex >= 0 ? available.splice(matchIndex, 1)[0] : undefined;
    return {
      id: previous?.id
        ?? `step_${
          createHash("sha256").update(`${entry.step}\0${now}`).digest("hex").slice(0, 16)
        }`,
      text: entry.step,
      status: entry.status,
      createdAt: previous?.createdAt ?? now,
      updatedAt: previous?.status === entry.status ? previous.updatedAt : now,
    };
  });
  const saved = sessionManager.saveTaskPlan(items, existing?.goal, binding);
  sessionManager.logEvent("model_task_plan_update", {
    instructionId,
    scopeReduced: Boolean(removed),
    explanation: update.explanation?.slice(0, 1000),
    itemCount: items.length,
  });
  if (!saved) throw Error("The current session is unavailable.");
  // The current plan is already supplied through task-state deltas.
  return {
    total: items.length,
    completed: items.filter(item => item.status === "completed").length,
    active: items.find(item => item.status === "in_progress")?.text,
  };
}

const savedReview = z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(8);
const fileKey = (path: string) => createHash("sha256").update(path).digest("hex");

const stepReview = z.object({
  steps: savedReview.max(32),
  files: savedReview.max(64),
  remaining: z.number().int().min(0).max(2),
});

/** Require shrinking delivery gaps or both fewer open steps and new verified files. */
export function nextPlanReview(
  metadata: Record<string, unknown> | undefined,
  missing: readonly string[],
  confirmed: readonly string[],
  progress?: { steps: readonly string[]; files: readonly string[] },
) {
  const pending = missing.map(fileKey);
  if (
    progress && !pending.length && progress.steps.length && progress.steps.length <= 32
    && progress.files.length <= 64
  ) {
    const steps = progress.steps.map(fileKey);
    const files = progress.files.map(fileKey);
    let remaining = 2;
    if (metadata?.planReviewRequested === true) {
      const prior = stepReview.safeParse(metadata.planReviewProgress).data;
      if (
        !prior || !prior.remaining || steps.length >= prior.steps.length
        || steps.some(id => !prior.steps.includes(id))
        || !files.some(id => !prior.files.includes(id))
        || prior.files.some(id => !files.includes(id))
      ) return;
      remaining = prior.remaining - 1;
    }
    return {
      planReviewRequested: true,
      planReviewMissing: pending,
      planReviewProgress: { steps, files, remaining },
    };
  }
  if (metadata?.planReviewRequested === true) {
    const prior = savedReview.safeParse(metadata.planReviewMissing).data;
    if (!prior || pending.length >= prior.length || pending.some(id => !prior.includes(id))) return;
    const verified = new Set(confirmed.map(fileKey));
    if (prior.some(id => !pending.includes(id) && !verified.has(id))) return;
  }
  return { planReviewRequested: true, planReviewMissing: pending };
}

/** Only an execution plan owned by this instruction can block its delivery. */
export function outstandingWork(
  plan: TaskPlan | undefined,
  instructionId: string | undefined,
  hasEdits: boolean,
) {
  if (
    !plan?.binding || plan.binding.instructionId !== instructionId
    || plan.binding.purpose === "proposal"
  ) return [];
  if (!hasEdits && plan.binding.purpose !== "execution") return [];
  return plan.items.filter(item => item.status !== "completed");
}

type ChecklistChange =
  | { type: "add"; text: string; instructionId?: string }
  | { type: "status"; id: string; status: TaskPlanItem["status"] }
  | { type: "remove"; id: string }
  | { type: "clear" };

/** Apply an explicit user edit. Only a new item can start a checklist for a new task. */
export function editChecklist(
  session: SessionManager,
  change: ChecklistChange,
): TaskPlan | undefined {
  const saved = session.getTaskPlan();
  if (change.type === "clear") return session.saveTaskPlan([], saved?.goal);
  const now = new Date().toISOString();
  if (change.type === "add") {
    const plan = activePlan(saved, change.instructionId);
    const item: TaskPlanItem = {
      id: "step_" + randomUUID(),
      text: change.text.trim(),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
    return session.saveTaskPlan([...(plan?.items ?? []), item], plan?.goal, plan?.binding);
  }
  if (!saved?.items.some(item => item.id === change.id)) return;
  const items = change.type === "remove"
    ? saved.items.filter(item => item.id !== change.id)
    : saved.items.map((item): TaskPlanItem => {
      if (item.id === change.id) return { ...item, status: change.status, updatedAt: now };
      if (change.status === "in_progress" && item.status === "in_progress")
        return { ...item, status: "pending", updatedAt: now };
      return item;
    });
  return session.saveTaskPlan(items, saved.goal, saved.binding);
}
