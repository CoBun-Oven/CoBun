import { buildCoBunBrowser } from "./build-cobun-browser.mjs";
import { build } from "esbuild";
import { generateDtsBundle } from "dts-bundle-generator";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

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
  ...(cli
    ? {
      entryPoints: [entry, "src/desktop.ts", "src/task-worker.ts"],
      outdir: "dist",
      splitting: true,
      chunkNames: "shared-[hash]",
    }
    : { entryPoints: [entry], outfile: "dist/index.js" }),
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
if (cli || manifest.name === "@cobun-oven/core") {
  await build({
    entryPoints: ["../../packages/core/src/agent/GitRefTransaction.ts"],
    outfile: "dist/gitCommitPublisher.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    target: "es2022",
    external: dependencies,
  });
}
if (cli || manifest.name === "@cobun-oven/shared") {
  for (
    const file of ["processHost.mjs", "commandGuardian.mjs", "commandLifecycle.mjs", "context.wasm"]
  )
    copyFileSync(new URL("../packages/shared/src/" + file, import.meta.url), "dist/" + file);
}
if (cli) {
  const pdf = "node_modules/pdfjs-dist/";
  mkdirSync("dist/pdfjs", { recursive: true });
  for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"])
    copyFileSync(pdf + "legacy/build/" + file, "dist/pdfjs/" + file);
  for (const name of ["LICENSE", "cmaps", "standard_fonts"])
    cpSync(pdf + name, "dist/pdfjs/" + name, { recursive: true });
  if (process.platform === "darwin" || process.env.COBUN_MAC_BROWSER_BUNDLE)
    buildCoBunBrowser("dist", process.env.COBUN_MAC_BROWSER_BUNDLE);
  chmodSync("dist/index.js", 0o755);
  cpSync("src/runtime/oauth/marks", "dist/marks", { recursive: true });
  mkdirSync("dist/layout", { recursive: true });
  const layout = "src/workspace-ui/layout/";
  for (const asset of readdirSync(layout)) {
    if (asset === "desktop.html" || asset.endsWith(".css"))
      copyFileSync(layout + asset, "dist/layout/" + asset);
  }
  mkdirSync("dist/safari-extension", { recursive: true });
  for (const name of ["manifest.json", "page.js", "popup.js", "popup.html", "popup.css"]) {
    copyFileSync("../../editors/safari/" + name, "dist/safari-extension/" + name);
  }
}
