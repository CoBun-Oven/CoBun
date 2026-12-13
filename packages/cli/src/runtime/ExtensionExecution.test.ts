import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { equal, deepEqual } from "node:assert/strict";
import { ExtensionManager } from "./ExtensionManager.js";
import {
  hashExtensionSigningTree,
  loadCoBunExtensionManifest,
  applyInstalledExtensionContributions,
  getInstalledExtensionToolContributions,
  DEFAULT_CONFIG,
} from "@cobun-oven/config";
import { canonicalJsonStringify } from "@cobun-oven/shared";
import { ExtensionProcessTool } from "@cobun-oven/tools";
import { it } from "node:test";
it("executes a signed installation in the native macOS sandbox and rejects post-load changes", {
  skip: process.platform !== "darwin" || Number(process.versions.node.split(".")[0]) < 24,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-signed-tool-"));
  try {
    const cwd = join(root, "work");
    const home = join(root, "home");
    const src = join(root, "src");
    for (const dir of [cwd, home, src]) mkdirSync(dir);
    const file = join(src, "extension.json");
    const manifestSource = {
      schemaVersion: 1,
      id: "com.example.fixture",
      displayName: "Example",
      version: "1.0.0",
      cobun: { minVersion: "0.1.0" },
      permissions: { process: true },
      contributes: { tools: [{ name: "local", path: "definition.json", risk: "read" }] },
    };
    writeFileSync(file, JSON.stringify(manifestSource));
    writeFileSync(
      join(src, "definition.json"),
      JSON.stringify({
        schemaVersion: 1,
        description: "Return an integer",
        runtime: "node",
        entrypoint: "tool.mjs",
        inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      }),
    );
    writeFileSync(
      join(src, "tool.mjs"),
      'process.stdin.resume();process.stdin.on("end",()=>console.log(JSON.stringify({protocol:"cobun-extension-tool-result-v1",ok:true,data:{answer:42}})))',
    );
    const manifest = loadCoBunExtensionManifest(src, "extension.json");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const value = sign(
      null,
      Buffer.from(
        canonicalJsonStringify({
          manifest,
          digest: hashExtensionSigningTree(src, "extension.json"),
        }),
      ),
      privateKey,
    ).toString("base64");
    writeFileSync(
      file,
      JSON.stringify({
        ...manifestSource,
        signature: { algorithm: "ed25519", keyId: "fixture", value },
      }),
    );
    const installed = new ExtensionManager(home).install(src, "extension.json", { trust: true });
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.security.extensionTrustRoots = {
      fixture: publicKey.export({ type: "spki", format: "pem" }).toString(),
    };
    const config = applyInstalledExtensionContributions(cfg, home);
    const tools = getInstalledExtensionToolContributions(config);
    equal(tools.length, 1);
    const tool = new ExtensionProcessTool(tools[0]!);
    const context = { cwd, sessionId: "test", config };
    const result = await tool.execute({}, context);
    equal(result.ok, true, result.error);
    deepEqual(result.data, { answer: 42 });
    writeFileSync(join(installed.path, "tool.mjs"), "throw Error('modified')");
    const invalid = await tool.execute({}, context);
    equal(invalid.ok, false);
    equal(invalid.failure?.details?.executionStarted, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
