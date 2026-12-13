import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonClient } from "./DaemonClient.js";
import { DaemonServer } from "./DaemonServer.js";
import { DaemonStore } from "./DaemonStore.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";
import { generateKeyPairSync, sign } from "crypto";
import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { JwtDaemonAuthenticator } from "./DaemonIdentity.js";

function createToken(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  claims: Record<string, unknown>,
  header: Record<string, unknown> = { alg: "RS256", kid: "key-1", typ: "JWT" },
): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode(header)}.${encode(claims)}`;
  const signature = sign("RSA-SHA256", Buffer.from(input), privateKey).toString(
    "base64url",
  );
  return `${input}.${signature}`;
}

describe("JwtDaemonAuthenticator", () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = keys.publicKey.export({ format: "jwk" });
  if (!jwk.n || !jwk.e)
    throw new Error("RSA fixture is missing public parameters");
  const publicJwk = { kty: "RSA" as const, n: jwk.n, e: jwk.e };

  it("carries signed identities through the typed client and enforces their scopes", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-identity-"));
    const issuer = "https://issuer.example.test";
    const audience = "cobun-daemon";
    const server = new DaemonServer({
      store: new DaemonStore(cwd),
      tokenStore: new DaemonTokenStore(join(cwd, "token")),
      allowedRoots: [cwd],
      runner: {
        async run() {
          throw Error("Unexpected dispatch");
        },
      },
      authenticators: [
        new JwtDaemonAuthenticator({ issuer, audience, keys: { "key-1": publicJwk } }),
      ],
    });
    try {
      const { port } = await server.start();
      const baseUrl = "http://127.0.0.1:" + port;
      const token = createToken(keys.privateKey, {
        iss: issuer,
        aud: audience,
        sub: "reader",
        scope: "read",
        exp: Math.floor(Date.now() / 1000) + 60,
      });
      const client = new DaemonClient({ baseUrl, token });
      expect((await client.health()).ok).toBe(true);
      await expect(client.shutdown()).rejects.toThrow(/forbidden|scope/i);
      expect(() => new DaemonClient({ baseUrl, token: "a".repeat(16385) })).toThrow(/bounded/);
      expect(() => new DaemonClient({ baseUrl, token: "a\nb" })).toThrow(/bounded/);
    } finally {
      await server.stop();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("verifies issuer, audience, time, signature, and mapped scopes", () => {
    const authenticator = new JwtDaemonAuthenticator({
      issuer: "https://issuer.example.test",
      audience: "cobun-daemon",
      keys: { "key-1": publicJwk },
      roleScopes: { operator: ["read", "submit", "control"] },
    });
    const now = Math.floor(Date.now() / 1_000);
    const token = createToken(keys.privateKey, {
      iss: "https://issuer.example.test",
      aud: ["other", "cobun-daemon"],
      sub: "alice@example.test",
      exp: now + 60,
      nbf: now - 1,
      roles: ["operator"],
    });
    const identity = authenticator.authenticate({
      authorization: `Bearer ${token}`,
    });
    expect(identity).toMatchObject({
      id: "oidc:alice@example.test",
      authMethod: "jwt",
      scopes: ["control", "submit", "read"],
      keyId: "key-1",
    });
  });

  it("keeps distinct long subjects distinct when used to scope task submissions", () => {
    const issuer = "https://issuer.example.test";
    const authenticator = new JwtDaemonAuthenticator({
      issuer,
      audience: "cobun-daemon",
      keys: { "key-1": publicJwk },
    });
    const subjectId = (suffix: string) => {
      const token = createToken(keys.privateKey, {
        iss: issuer,
        aud: "cobun-daemon",
        sub: "a".repeat(123) + suffix,
        scope: "submit",
        exp: Math.floor(Date.now() / 1000) + 60,
      });
      return authenticator.authenticate({ authorization: "Bearer " + token })?.id;
    };
    const id = subjectId("x");
    expect(id).toBeDefined();
    expect(subjectId("x")).toBe(id);
    expect(subjectId("y")).not.toBe(id);
  });

  it("fails closed for expired, wrong-audience, unsigned, and insufficient-scope tokens", () => {
    const authenticator = new JwtDaemonAuthenticator({
      issuer: "https://issuer.example.test",
      audience: "cobun-daemon",
      keys: { "key-1": publicJwk },
      requiredScopes: ["admin"],
    });
    const now = Math.floor(Date.now() / 1_000);
    const base = {
      iss: "https://issuer.example.test",
      sub: "alice",
      exp: now - 600,
      scope: "read",
    };
    expect(
      authenticator.authenticate({
        authorization: `Bearer ${createToken(keys.privateKey, base)}`,
      }),
    ).toBeUndefined();
    expect(
      authenticator.authenticate({
        authorization: `Bearer ${
          createToken(keys.privateKey, { ...base, exp: now + 60, aud: "wrong" })
        }`,
      }),
    ).toBeUndefined();
    expect(
      authenticator.authenticate({
        authorization: `Bearer ${
          createToken(keys.privateKey, { ...base, exp: now + 60 }, { alg: "none", kid: "key-1" })
        }`,
      }),
    ).toBeUndefined();
  });
});
