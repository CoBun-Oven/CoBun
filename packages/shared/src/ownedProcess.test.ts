import { once } from "node:events";
import { it, expect } from "../../../scripts/testing/support.mjs";
import { spawnTaskProcess } from "./ownedProcess.js";

it("forwards worker input, output, scoped environment and exit status through its host", async () => {
  const child = spawnTaskProcess(process.execPath, [
    "-e",
    `
    process.stdin.on("data", chunk => process.stdout.write(process.env.FIXTURE_PREFIX + chunk));
    process.stdin.on("end", () => process.exitCode = 7);
  `,
  ], { cwd: process.cwd(), env: { FIXTURE_PREFIX: "ok-" } });
  let output = "";
  child.stdout.on("data", chunk => {
    output += chunk;
  });
  const closed = once(child, "close");
  child.stdin.end("input");
  expect((await closed)[0]).toBe(7);
  expect(output).toBe("ok-input");
});
