import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveNpmInvocation } from "./npm-runner.mjs";
import deps from "./desktop-runtime-lock.json" with { type: "json" };

const cli = JSON.parse(
  readFileSync(new URL("../packages/cli/package.json", import.meta.url), "utf8"),
);

/** Build a frozen npm install plan for the verified tarball, without resolving semver ranges. */
export function runtimeLock(bytes) {
  const spec = "file:cli.tgz";
  const packages = {
    "": {
      name: "cobun-runtime",
      version: cli.version,
      private: true,
      dependencies: { [cli.name]: spec },
    },
    ["node_modules/" + cli.name]: {
      version: cli.version,
      resolved: spec,
      integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64"),
      dependencies: cli.dependencies,
    },
  };
  for (const [name, { version, integrity, dependencies }] of Object.entries(deps)) {
    packages["node_modules/" + name] = {
      version,
      integrity,
      ...(dependencies ? { dependencies } : {}),
      resolved: "https://registry.npmjs.org/" + name + "/-/" + name.split("/").at(-1) + "-"
        + version + ".tgz",
    };
  }
  return {
    name: "cobun-runtime",
    version: cli.version,
    lockfileVersion: 3,
    requires: true,
    packages,
  };
}

/** Install all desktop runtimes from the same exact packages and integrity hashes. */
export function installDesktopRuntime(archive, directory) {
  const path = join(directory, "cli.tgz");
  copyFileSync(archive, path);
  const lock = runtimeLock(readFileSync(path));
  writeFileSync(join(directory, "package.json"), JSON.stringify(lock.packages[""]));
  writeFileSync(join(directory, "package-lock.json"), JSON.stringify(lock));
  const npm = resolveNpmInvocation([
    "ci",
    "--ignore-scripts",
    "--omit=dev",
    "--no-audit",
    "--no-fund",
  ]);
  execFileSync(npm.command, npm.args, { cwd: directory, stdio: "inherit" });
  const modules = join(directory, "node_modules");
  const installed = JSON.parse(readFileSync(join(modules, cli.name, "package.json"), "utf8"));
  if (
    installed.name !== cli.name || installed.version !== cli.version
    || !isDeepStrictEqual(installed.dependencies, cli.dependencies)
  ) {
    throw Error("The supplied CLI does not match the desktop runtime lock.");
  }
  for (const name of [
    "cli.tgz",
    "package.json",
    "package-lock.json",
    "node_modules/.package-lock.json",
    "node_modules/.bin",
    "node_modules/zod/src",
    "node_modules/saxes/saxes.js.map",
    "node_modules/xmlchars/xmlchars.js.map",
    "node_modules/xmlchars/xml/1.0/ed4.js.map",
    "node_modules/xmlchars/xml/1.0/ed5.js.map",
    "node_modules/xmlchars/xml/1.1/ed2.js.map",
    "node_modules/xmlchars/xmlns/1.0/ed3.js.map",
    "node_modules/@xterm/xterm/src",
    "node_modules/@xterm/xterm/lib/xterm.js.map",
    "node_modules/@xterm/xterm/lib/xterm.mjs.map",
  ]) {
    rmSync(join(directory, name), { recursive: true, force: true });
  }
}

/** Remove Mac-only bundles and reject development files in non-Mac installers. */
export function preparePortableModules(bin) {
  const modules = join(bin, "node_modules");
  const cli = join(modules, "@cobun-oven/cobun");
  for (const name of ["CoBun Browser.app", "safari-extension"]) {
    rmSync(join(cli, "dist", name), { recursive: true, force: true });
  }
  for (const path of readdirSync(modules, { recursive: true })) {
    if (
      /(^|[\\/])(tests?|__tests__|fixtures|\.cobun|\.git|\.npmrc|\.env(?:\..*)?)$|\.(map|pem|key|pfx)$/i
        .test(path)
    ) throw new Error("Unexpected development or private file in desktop runtime: " + path);
  }
}
