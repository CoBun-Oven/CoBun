import { resolve } from "node:path";
import { buildInheritedChildEnvironment, spawnTaskProcess } from "@cobun-oven/shared";
import { Answer } from "./ModelComparison.js";

import { boundedTaskArgs } from "../BoundedTask.js";

/** Run through the normal CLI policy, approval and cost controls in a supervised process. */
export async function comparisonWorker(
  root: string,
  provider: string,
  model: string,
  prompt: string,
  ref: unknown,
  budget: number,
  edit: boolean,
  signal: AbortSignal,
  entry = process.argv[1],
) {
  signal.throwIfAborted();
  const child = spawnTaskProcess(process.execPath, [
    resolve(entry),
    "exec",
    "--output-format",
    "json",
    "--provider",
    provider,
    "--model",
    model,
    ...boundedTaskArgs(budget, edit),
    "--comparison-checkout",
    JSON.stringify(ref),
    "-",
  ], { cwd: root, env: buildInheritedChildEnvironment() });
  const stop = () => {
    if (child.connected) child.send("stop", () => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    let body = "", large = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (large) return;
      if (body.length + chunk.length > 2 * 1024 * 1024) {
        large = true;
        stop();
        return;
      }
      body += chunk;
    });
    child.stderr.resume();
    child.stdin.on("error", () => {/* Close status decides whether the request succeeded. */});
    const closed = new Promise<number | null>((done, reject) => {
      child.once("error", reject);
      child.once("close", done);
    });
    child.stdin.end(prompt);
    const code = await closed;
    signal.throwIfAborted();
    if (large) throw Error("Oversized comparison output.");
    const answer = Answer.parse(JSON.parse(body));
    if (code !== 0 && answer.status === "completed") throw Error("Incomplete execution.");
    return answer;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
