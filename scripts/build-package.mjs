import { buildCoBunBrowser } from "./build-cobun-browser.mjs";
import { build } from "esbuild";
import { generateDtsBundle } from "dts-bundle-generator";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const entry = "src/index.ts";
const cli = manifest.name === "@cobun-oven/cobun";
const dependencies = Object.keys(manifest.dependencies ?? {});
if (
  cli && process.argv.includes("--pack") && process.platform !== "darwin"
  && !process.env.COBUN_MAC_BROWSER_BUNDLE
) {
  throw new Error(
    "Packing the CLI requires COBUN_MAC_BROWSER_BUNDLE from the matching macOS build.",
  );
}

// The published CLI includes workspace implementations and their private
// dependencies. Its declared runtime dependencies remain external.
const declarations = generateDtsBundle(
  [{ filePath: entry, output: { noBanner: true } }],
  { preferredConfigPath: "tsconfig.json" },
);
rmSync("dist", { recursive: true, force: true });
await build({
  entryPoints: [entry],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "es2022",
  external: dependencies,
  ...(cli && {
    banner: {
      js: `import { createRequire as _createRequire } from "node:module";
import { fileURLToPath as _fileURLToPath } from "node:url";
import { dirname as _dirname } from "node:path";
const require = _createRequire(import.meta.url);
const __filename = _fileURLToPath(import.meta.url);
const __dirname = _dirname(__filename);`,
    },
  }),
});
writeFileSync("dist/index.d.ts", declarations[0]);
if (cli || manifest.name === "@cobun-oven/shared") {
  copyFileSync(
    new URL("../packages/shared/src/processHost.mjs", import.meta.url),
    "dist/processHost.mjs",
  );
}
if (cli) {
  if (process.platform === "darwin" || process.env.COBUN_MAC_BROWSER_BUNDLE)
    buildCoBunBrowser("dist", process.env.COBUN_MAC_BROWSER_BUNDLE);
  chmodSync("dist/index.js", 0o755);
  mkdirSync("dist/layout", { recursive: true });
  for (const asset of ["desktop.html", "desktop.css"]) {
    copyFileSync("src/workspace-ui/layout/" + asset, "dist/layout/" + asset);
  }
  mkdirSync("dist/safari-extension", { recursive: true });
  for (const name of ["manifest.json", "page.js", "popup.js", "popup.html", "popup.css"]) {
    copyFileSync("../../editors/safari/" + name, "dist/safari-extension/" + name);
  }
}
