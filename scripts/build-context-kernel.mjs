// Compile with the pinned Rust release. End users and JS-only builds need no Rust toolchain.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = "1.100.1";
const directory = mkdtempSync(join(tmpdir(), "cobun-budget-"));
try {
  const output = join(directory, "context.wasm");
  const asset = join(root, "packages/shared/src/context.wasm");
  execFileSync("rustup", [
    "run",
    version,
    "rustc",
    "native/context/kernel.rs",
    "--edition=2024",
    "--target=wasm32-unknown-unknown",
    "--crate-type=cdylib",
    "-Copt-level=3",
    "-Ctarget-feature=+simd128",
    "-Cpanic=abort",
    "-Cstrip=symbols",
    "-Clink-arg=-zstack-size=16384",
    "-o",
    output,
  ], { cwd: root, stdio: "inherit" });
  const bytes = readFileSync(output);
  if (WebAssembly.Module.imports(new WebAssembly.Module(bytes)).length)
    throw Error("Unexpected context kernel import.");
  if (process.argv.includes("--check")) {
    if (!bytes.equals(readFileSync(asset))) throw Error("Rebuild the context kernel.");
  } else writeFileSync(asset, bytes);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
