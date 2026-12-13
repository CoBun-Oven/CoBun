import { aggregateAcceptanceReports } from "@cobun-oven/core";
import { loadAcceptanceReport } from "../../packages/cli/src/commands/eval.ts";

const paths = process.argv.slice(2);
if (!paths.length || paths.length > 100)
  throw Error("Provide 1–100 workspace-relative report paths.");
const reports = paths.map(path => loadAcceptanceReport(process.cwd(), path));
console.log(JSON.stringify(aggregateAcceptanceReports(reports), null, 2));
