import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { generateKeyPairSync, sign } from "crypto";
import { tmpdir } from "os";
import { join } from "path";
import {
  loadCoBunExtensionManifest,
  CoBunExtensionManifestSchema,
  verifyCoBunExtensionSignature,
} from "./ExtensionManifest.js";
import { canonicalJsonStringify } from "@cobun-oven/shared";

describe("CoBun extension manifest", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-extension-"));
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("validates versioned contributions and explicit permissions", () => {
    const manifest = CoBunExtensionManifestSchema.parse({
      schemaVersion: 1,
      id: "com.example.review",
      displayName: "Review tools",
      version: "1.2.3",
      cobun: { minVersion: "0.1.7" },
      permissions: {
        filesystem: [{ mode: "read", scope: "src" }],
      },
      contributes: {
        commands: [{ name: "review", path: "commands/review.md" }],
        skills: [{ name: "security", path: "skills/security/SKILL.md" }],
      },
    });

    expect(manifest.permissions.process).toBe(false);
    expect(manifest.contributes.commands[0].name).toBe("review");
  });

  it("loads YAML inside the workspace and rejects escaping paths", () => {
    writeFileSync(
      join(cwd, "extension.yaml"),
      [
        "schemaVersion: 1",
        "id: com.example.safe",
        "displayName: Safe extension",
        "version: 1.0.0",
        "cobun:",
        "  minVersion: 0.1.7",
      ].join("\n"),
      "utf8",
    );
    expect(loadCoBunExtensionManifest(cwd, "extension.yaml").id).toBe(
      "com.example.safe",
    );
    expect(() => loadCoBunExtensionManifest(cwd, "../extension.yaml")).toThrow(
      "outside workspace boundary",
    );
    expect(() =>
      CoBunExtensionManifestSchema.parse({
        schemaVersion: 1,
        id: "com.example.unsafe",
        displayName: "Unsafe",
        version: "1.0.0",
        cobun: { minVersion: "0.1.7" },
        contributes: {
          commands: [{ name: "escape", path: "../escape.md" }],
        },
      })
    ).toThrow("inside the extension directory");
  });

  it("verifies an Ed25519 trust-root signature over the manifest and tree digest", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const unsigned = CoBunExtensionManifestSchema.parse({
      schemaVersion: 1,
      id: "com.example.signed",
      displayName: "Signed extension",
      version: "1.0.0",
      cobun: { minVersion: "0.1.7" },
    });
    const digest = "a".repeat(64);
    const payload = canonicalJsonStringify({ manifest: unsigned, digest });
    const value = sign(null, Buffer.from(payload), privateKey).toString(
      "base64",
    );
    const signedManifest = CoBunExtensionManifestSchema.parse({
      ...unsigned,
      signature: { algorithm: "ed25519", keyId: "release", value },
    });
    const root = publicKey.export({ type: "spki", format: "pem" }).toString();

    expect(
      verifyCoBunExtensionSignature(signedManifest, digest, { release: root }),
    ).toBe(true);
    expect(
      verifyCoBunExtensionSignature(signedManifest, "b".repeat(64), {
        release: root,
      }),
    ).toBe(false);
  });
});
