import type { AgentChildRunner } from "./AgentChildRunner.js";
import { parseParallelWorkPlan, writerPlanPrompt } from "./ParallelWorkPlan.js";

type PlannerInput = Pick<
  Parameters<AgentChildRunner["run"]>[0],
  "cwd" | "task" | "model" | "options" | "signal"
>;
interface PlanningPolicy {
  mission?: string;
  budgetLimit: number;
  canRetry(): boolean;
  spent(): number;
  beforeRetry(): void;
}

/** Reject ambiguous assignments before dispatch. Retry only the read-only planner, once, with its unused budget. */
export async function planTeamWork(
  request: PlannerInput,
  policy: PlanningPolicy,
  children: Pick<AgentChildRunner, "run">,
) {
  const { mission, budgetLimit } = policy;
  const allocation = 0.15;
  let budgetFraction = allocation;
  for (let attempt = 0;; attempt++) {
    const { outcome, text: plan } = await children.run({
      ...request,
      role: attempt ? "planner:retry" : "planner",
      task: "Plan: " + request.task,
      prompt: "Create a detailed implementation plan for: " + request.task,
      budgetFraction,
      mode: "read",
      scopes: ["workspace"],
      options: {
        ...request.options,
        systemPromptOverride: attempt
          ? writerPlanPrompt
            + "\nThe first plan was invalid. Rebuild it from the original objective. Return only strict JSON. Each dependsOn must reference another task ID."
          : writerPlanPrompt,
      },
    });
    if (outcome.status !== "completed") return { plan, outcome, workPlan: undefined };
    try {
      const workPlan = parseParallelWorkPlan(plan, "dispatch");
      if (mission && !workPlan)
        throw Error("A mission needs a structured plan. No writers were started.");
      return { plan, workPlan, outcome };
    } catch (error) {
      if (
        !mission || attempt || !policy.canRetry() || request.signal?.aborted || !(budgetLimit > 0)
      ) throw error;
      budgetFraction = allocation - policy.spent() / budgetLimit;
      if (!(budgetFraction > 0)) throw error;
      policy.beforeRetry();
    }
  }
}
