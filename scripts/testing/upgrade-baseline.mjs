// Exercise upgrades with the exact published packages, even before the new tag exists.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const packages = new Map([
  ["linux-x64", [
    "Linux-amd64.deb",
    "12afbc84f16b5e141783d7c1941b85d4474109248958d60bc14b545137e26c37",
  ]],
  ["linux-arm64", [
    "Linux-arm64.deb",
    "8fdf7f1e21c9db99ace50f17011b7f3197e72ab50a9e298c2a363355c4177de2",
  ]],
  ["win32-x64", [
    "Windows-x64-Setup.exe",
    "5e4a3630f14493186f35ae82123a8e757782d3bcaff2b70d3f61dd9765736c7c",
  ]],
  ["win32-arm64", [
    "Windows-arm64-Setup.exe",
    "10f21fbb59a70ab6745ac83f4d1b30c388f833ba90675477ccd6bb0a0af77284",
  ]],
  ["darwin-arm64", [
    "macOS-arm64.dmg",
    "26b12e6ec367f7fd91091615387b5f58332285bc40f15f93d231c6edc54584e5",
  ]],
]);
const artifact = packages.get(process.platform + "-" + process.arch);
assert.ok(artifact, "No previous installer for this platform");
const [name, digest] = artifact;
const file = "output/baseline." + name.split(".").at(-1);
const url = "https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v2.0.0/CoBun-2.0.0-"
  + name;
execFileSync("curl", ["-fsSL", "--retry", "3", "--max-time", "180", "-o", file, url], {
  stdio: "inherit",
});
assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), digest);
