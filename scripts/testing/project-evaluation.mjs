import { parseArgs } from "node:util";
import { evaluateProjects, evaluateAllProjects } from "./project-workloads.mjs";

const { values } = parseArgs({
  options: {
    all: { type: "boolean" },
    muse: { type: "boolean" },
    flash: { type: "boolean" },
    json: { type: "boolean" },
    baseline: { type: "string" },
    task: { type: "string" },
    "max-tool-regression-percent": { type: "string" },
    "max-cost-regression-percent": { type: "string" },
    "max-duration-regression-percent": { type: "string" },
  },
});
if (values.all) {
  if (Object.keys(values).some(name => name !== "json" && name !== "all"))
    throw Error("--all runs only the offline project suite. Only --json may be combined with it.");
  const report = await evaluateAllProjects(process.cwd());
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    for (const suite of report.suites)
      for (const result of suite.results) {
        console.log(
          (result.passed ? "✔ " : "✖ ") + result.taskId + " · " + result.durationMs + "ms · "
            + suite.runId,
        );
      }
    const recovery = report.summary.delivery;
    console.log(
      "Offline " + report.passedTasks + "/" + report.totalTasks + " • Recovered "
        + (recovery.resumedTasks ? recovery.recoveredTasks + "/" + recovery.resumedTasks : "n/a")
        + " • Task time " + recovery.totalDurationMs + "ms",
    );
  }
  if (!report.passed) process.exitCode = 1;
} else await evaluateProjects(process.cwd(), {
    flash: values.flash,
    muse: values.muse,
    json: values.json,
    task: values.task,
    baseline: values.baseline,
    maxToolRegressionPercent: values["max-tool-regression-percent"],
    maxCostRegressionPercent: values["max-cost-regression-percent"],
    maxDurationRegressionPercent: values["max-duration-regression-percent"],
  });
