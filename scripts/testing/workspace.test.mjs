import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { describe, expect, it } from "./support.mjs";

import { testExcludes, workspaceAliases } from "./workspace.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

it("isolates the test home and shadows native credential helpers without invoking them", () => {
  const root = dirname(tmpdir());
  expect(homedir()).toBe(join(root, "home"));
  if (process.platform === "win32") return;
  const bin = process.env.PATH.split(delimiter)[0];
  expect(bin).toBe(join(root, "bin"));
  expect(readFileSync(join(bin, "security"), "utf8")).toBe("#!/bin/sh\nexit 44\n");
  expect(readFileSync(join(bin, "secret-tool"), "utf8")).toBe("#!/bin/sh\nexit 1\n");
});

describe("native test workspace aliases", () => {
  it("maps every workspace package to an existing source entry", () => {
    const packagesDirectory = join(repositoryRoot, "packages");
    const packageNames = readdirSync(packagesDirectory, {
      withFileTypes: true,
    })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const manifestPath = join(
          packagesDirectory,
          entry.name,
          "package.json",
        );
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        if (typeof manifest.name !== "string") {
          throw new Error(
            `Workspace package is missing a name: ${manifestPath}`,
          );
        }
        return manifest.name;
      })
      .sort();

    expect(Object.keys(workspaceAliases).sort()).toEqual(packageNames);
    for (const sourcePath of Object.values(workspaceAliases)) {
      expect(existsSync(sourcePath), sourcePath).toBe(true);
    }
    expect(testExcludes).toContain("output/**");
  });
});
