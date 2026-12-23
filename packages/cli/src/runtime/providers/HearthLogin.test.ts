import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigLoader,
  CredentialsManager,
  DEFAULT_CONFIG,
  HEARTH_CREDENTIAL_SLOT,
  ProviderProfileStore,
} from "@cobun-oven/config";
import { redactSecrets } from "@cobun-oven/shared";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { ProviderAuthActionSchema } from "../../workspace-protocol/ProviderAuth.js";
import { applyWebUiProviderAuthAction, listWebUiProviderProfiles } from "./ProviderAuthService.js";
import { connectHearth, readHearthBalance } from "./HearthLogin.js";

const action = {
  action: "hearth-login" as const,
  contact: "sample@example.test",
  password: " space matters ",
};
const apiKey = "rk-" + randomBytes(32).toString("base64url");

describe("Hearth account connection", () => {
  it("keeps pending model details only on re-login to the same account", async () => {
    const login = (username: string, partial: boolean): typeof fetch => async (_url, init) =>
      init?.method === "POST"
        ? Response.json({ username, apiKey })
        : Response.json(
          {
            media: { image: ["studio"], video: partial ? [] : ["hearth-video"] },
            data: [{
              id: "studio",
              ...(partial
                ? {}
                : {
                  input_modalities: ["text", "image"],
                  supported_reasoning_efforts: ["ultra", "persistent"],
                }),
            }],
          },
          { headers: partial ? { "X-Hearth-Catalog": "partial" } : {} },
        );
    const first = await connectHearth(action, undefined, login("sample", false));
    if (!first.ok) throw Error("fixture login failed");
    expect(first.profile.config.hearthMedia?.video).toEqual(["hearth-video"]);
    for (const name of ["sample", "other"]) {
      const next = await connectHearth(action, undefined, login(name, true), "en", first.profile);
      if (!next.ok) throw Error("fixture re-login failed");
      expect(next.profile.config.hearthMedia?.video).toEqual([]);
      const row = next.profile.config.modelCapabilities?.studio;
      expect(row?.vision).toBe(name === "sample" ? true : undefined);
      expect(row?.reasoningEfforts).toEqual(
        name === "sample" ? ["ultra", "persistent"] : undefined,
      );
    }
  });
  it("checks both endpoints, restores the correct model and signs out without disclosing secrets", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-hearth-"));
    try {
      const store = new ProviderProfileStore({ cobunDir: root });
      const credentials = new CredentialsManager({
        cobunDir: root,
        platform: "linux",
        keyStore: null,
      });
      const config = structuredClone(DEFAULT_CONFIG);
      const urls: string[] = [];
      const hearthFetch: typeof fetch = async (url, init) => {
        urls.push(String(url));
        expect(init?.redirect).toBe("error");
        if (init?.method === "POST") {
          expect(new Headers(init.headers).get("origin")).toBe("https://api.norabrown.studio");
          expect(JSON.parse(String(init.body))).toEqual({
            contact: action.contact,
            password: action.password,
          });
          return Response.json({ username: "sample", apiKey });
        }
        expect(new Headers(init?.headers).get("authorization") === "Bearer " + apiKey).toBe(true);
        return Response.json({ data: [{ id: "demo-model" }] });
      };
      const env = { [HEARTH_CREDENTIAL_SLOT]: "unrelated" };
      const deps = { store, credentials, env, hearthFetch };
      const refused = { ...deps, activateProvider: async () => ({ ok: false }) };
      expect((await applyWebUiProviderAuthAction(config, action, refused)).ok).toBe(false);
      expect(store.list()).toEqual([]);
      expect(credentials.hasSecret(HEARTH_CREDENTIAL_SLOT)).toBe(false);
      urls.length = 0;
      const result = await applyWebUiProviderAuthAction(config, action, deps);
      expect(result).toEqual({ ok: true, providerId: "hearth", discoveredModels: 1 });
      expect(urls).toEqual([
        "https://api.norabrown.studio/web/cobun/login",
        "https://api.norabrown.studio/v1/models",
      ]);
      const inventory = listWebUiProviderProfiles(config, deps);
      expect(inventory[0].hearthAccount).toBe(true);
      const revision = store.get("hearth")!.updatedAt;
      expect(inventory[0].hearthRevision).toBe(revision);
      const balance = await readHearthBalance(config, store, async (url, init) => {
        expect(url).toBe("https://api.norabrown.studio/v1/account?view=balance");
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get("authorization") === "Bearer " + apiKey).toBe(true);
        return Response.json({
          currency: "USD",
          balance: 4000000,
          held: 1000000,
          available: 3000000,
          customer: "private",
        });
      });
      expect(balance).toEqual({ availableMicros: 3000000, revision });
      for (const data of [
        { currency: "USD", balance: 4 },
        { currency: "EUR", available: 40 },
        { currency: "USD", available: 1.1 },
      ]) {
        expect(await readHearthBalance(config, store, async () => Response.json(data))).toBe(null);
      }
      expect(
        await readHearthBalance(
          config,
          store,
          async () => Response.json({ currency: "USD", available: 0 }),
        ),
      ).toEqual({ availableMicros: 0, revision });
      const saved = JSON.stringify([store.read(), config, inventory, result]);
      for (const value of [apiKey, action.contact, action.password])
        expect(saved.includes(value)).toBe(false);
      const next = ConfigLoader.loadSync(root, undefined, {
        homeDir: root,
        providerProfileStore: store,
        credentialsManager: credentials,
        env,
      });
      expect(next.models.default).toBe("demo-model");
      expect(next.providers.hearth.apiKey === apiKey).toBe(true);
      next.providers.hearth.baseUrl = "https://example.test/v1";
      expect(next.providers.hearth.apiKey).toBeUndefined();
      let called = false;
      expect(
        await readHearthBalance(next, store, async () => {
          called = true;
          return new Response();
        }),
      ).toBe(null);
      expect(called).toBe(false);
      const edit = await applyWebUiProviderAuthAction(config, {
        action: "save",
        preset: "custom-openai",
        providerId: "hearth",
        baseUrl: "https://example.test/v1",
      }, deps);
      expect(edit.ok).toBe(false);
      const previous = config.providers.hearth;
      expect(
        (await applyWebUiProviderAuthAction(
          config,
          { action: "delete", providerId: "hearth" },
          deps,
        )).ok,
      ).toBe(true);
      expect(previous.apiKey).toBeUndefined();
      expect(credentials.hasSecret(HEARTH_CREDENTIAL_SLOT)).toBe(false);
      expect(store.list()).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects forged endpoints and fails closed on invalid credentials, a broken catalog or redirection", async () => {
    expect(
      ProviderAuthActionSchema.safeParse({ ...action, baseUrl: "https://example.test" }).success,
    ).toBe(false);
    expect(redactSecrets("rk-" + "a".repeat(42) + "-")).toBe("rk-***REDACTED***");
    for (const status of [200, 302, 401, 429, 503]) {
      const result = await connectHearth(action, undefined, async (_url, init) => {
        if (init?.method === "GET") return Response.json({ data: [] });
        return Response.json({ apiKey, username: "sample", error: action.password }, { status });
      });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result).includes(action.password)).toBe(false);
      expect(JSON.stringify(result).includes(apiKey)).toBe(false);
    }
  });
});
