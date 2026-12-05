import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = resolve(root, "native/cobun-desktop");
const app = resolve(root, "output/desktop/CoBun.app");
const resources = resolve(app, "Contents/Resources");
const binaries = resolve(app, "Contents/MacOS");
mkdirSync(resources, { recursive: true });
mkdirSync(binaries, { recursive: true });
copyFileSync(resolve(source, "Info.plist"), resolve(app, "Contents/Info.plist"));
writeFileSync(
  resolve(resources, "runtime.json"),
  JSON.stringify({
    node: process.execPath,
    cli: resolve(root, "packages/cli/dist/index.js"),
  }),
);
copyFileSync(resolve(source, "launch.mjs"), resolve(resources, "launch.mjs"));
execFileSync("xcrun", [
  "swiftc",
  "-parse-as-library",
  "-O",
  resolve(source, "CoBun.swift"),
  "-o",
  resolve(binaries, "CoBun"),
], { stdio: "inherit" });
execFileSync("codesign", ["--force", "--sign", "-", app], { stdio: "inherit" });
console.log(app);
