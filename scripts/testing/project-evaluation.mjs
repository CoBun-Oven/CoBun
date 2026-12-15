import { parseArgs } from "node:util";
import { evaluateProjects } from "./project-workloads.mjs";

const { values } = parseArgs({
  options: {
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
await evaluateProjects(process.cwd(), {
  flash: values.flash,
  muse: values.muse,
  json: values.json,
  task: values.task,
  baseline: values.baseline,
  maxToolRegressionPercent: values["max-tool-regression-percent"],
  maxCostRegressionPercent: values["max-cost-regression-percent"],
  maxDurationRegressionPercent: values["max-duration-regression-percent"],
});
