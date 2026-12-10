import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../scripts/testing/support.mjs";
import { compileChangedFilePattern, findMatchingPaths } from "./findMatchingPaths.js";

it("matches named paths and directories and prunes ignored subtrees", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "cobun-discovery-"));
  try {
    await mkdir(join(cwd, "src", "generated"), { recursive: true });
    await writeFile(join(cwd, "src", "app.ts"), "");
    await writeFile(join(cwd, "src", "generated", "output.ts"), "");
    const options = {
      cwd,
      ignore: ["**/generated/**"],
      includeDirectories: true,
    };
    expect((await findMatchingPaths("**/*", options)).sort()).toEqual([
      "src",
      "src/app.ts",
    ]);
    expect(
      await findMatchingPaths("src/*.ts", { cwd, absolute: true }),
    ).toEqual([join(cwd, "src", "app.ts")]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it("treats file rules as positive patterns with literal bracket and brace names", () => {
  expect(compileChangedFilePattern("src/**")("src/nested/.config")).toBe(true);
  expect(compileChangedFilePattern("**/[id].ts")("[id].ts")).toBe(true);
  expect(compileChangedFilePattern("**/[id].ts")("i.ts")).toBe(false);
  expect(compileChangedFilePattern("!x")("other")).toBe(false);
  expect(compileChangedFilePattern("a{b,c}")("ab")).toBe(false);
});
