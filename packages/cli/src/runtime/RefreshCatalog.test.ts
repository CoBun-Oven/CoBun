import assert from "node:assert/strict";
import { it } from "../../../../scripts/testing/support.mjs";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { createProviderFromConfig } from "./ProviderFactory.js";
import { refreshCatalog } from "./RefreshCatalog.js";
import { catalogEfforts, taskEfforts } from "./CatalogEfforts.js";
import { SettingsPatchSchema } from "./webui/WebUiRequestSchemas.js";
import { discoverProviderModels } from "./ModelDiscovery.js";

it("refreshes the running adapter only once and uses explicit model levels", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.provider.default = "studio";
  config.providers.studio = {
    type: "openai-compatible",
    apiKey: "fixture",
    baseUrl: "https://example.test/v1",
    models: ["old"],
    modelCapabilities: {
      old: { kind: "chat", thinking: true },
      "future-model": {
        kind: "chat",
        maxContextTokens: 400000,
        outputModalities: ["image"],
        webSearch: true,
      },
      "local-*": { maxInputTokens: 1234 },
    },
  };
  const adapter = createProviderFromConfig(config);
  let count = 0;
  const request: typeof fetch = async url => {
    count++;
    assert.equal(String(url), "https://example.test/v1/models");
    return Response.json({
      data: [{
        id: "future-model",
        context_length: 128000,
        architecture: { input_modalities: ["text", "image", "video"], output_modalities: ["text"] },
        supported_reasoning_efforts: [{ effort: "high" }, "low", "bogus", "low"],
      }],
    });
  };
  const load = () => refreshCatalog(config, "studio", 2000, request);
  assert.deepEqual(await Promise.all([load(), load()]), [true, true]);
  assert.equal(await load(), false);
  assert.equal(count, 1);
  assert.deepEqual(config.providers.studio.models, ["future-model"]);
  assert.deepEqual(taskEfforts(adapter, "future-model"), ["low", "high"]);
  assert.deepEqual(taskEfforts(adapter, "other"), []);
  const caps = adapter.getModelCapabilities?.("future-model");
  assert.equal(caps?.maxContextTokens, 128000);
  assert.deepEqual(caps?.outputModalities, ["text"]);
  assert.equal(caps?.vision, true);
  assert.equal(caps?.webSearch, undefined);
  assert.equal(config.providers.studio.modelCapabilities?.old, undefined);
  assert.equal(adapter.getModelCapabilities?.("local-x").maxInputTokens, 1234);
});
it("keeps manual, offline and replaced profiles intact", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  const profile = config.providers.studio = {
    type: "openai-compatible" as const,
    apiKey: "fixture",
    baseUrl: "https://example.test/v1",
    models: ["saved"],
  };
  let count = 0;
  config.providers.studio.modelSource = "manual";
  const fail = async () => {
    count++;
    return new Response(null, { status: 404 });
  };
  assert.equal(await refreshCatalog(config, "studio", 1500, fail), false);
  assert.equal(count, 0);
  delete config.providers.studio.modelSource;
  assert.equal(await refreshCatalog(config, "studio", 1500, fail), false);
  assert.equal(count, 1);
  assert.deepEqual(profile.models, ["saved"]);
  config.providers.studio = { ...profile };
  const pending = refreshCatalog(
    config,
    "studio",
    1500,
    async () => Response.json({ data: [{ id: "stale" }] }),
  );
  config.providers.studio = { ...profile, models: ["new"] };
  assert.equal(await pending, false);
  assert.deepEqual(config.providers.studio.models, ["new"]);
});
it("distinguishes effort controls from a simple thinking flag and keeps access changes separate", () => {
  assert.deepEqual(
    catalogEfforts({
      capabilities: { effort: { low: { supported: true }, high: false, max: true } },
    }),
    ["low", "max"],
  );
  assert.deepEqual(
    catalogEfforts({ capabilities: { thinking: false }, reasoning_efforts: ["low"] }),
    [],
  );
  assert.equal(catalogEfforts({ supported_parameters: ["reasoning"] }), undefined);
  assert.equal(catalogEfforts({ supported_parameters: ["reasoning_effort"] }), undefined);
  const reasoning = { provider: "studio", model: "a", effort: "high" };
  assert.ok(SettingsPatchSchema.safeParse({ reasoning }).success);
  assert.ok(
    !SettingsPatchSchema.safeParse({ reasoning, permissionMode: "auto", fullAccessConfirmed: true })
      .success,
  );
  assert.ok(
    !SettingsPatchSchema.safeParse({ reasoning: { ...reasoning, effort: "unknown" } }).success,
  );
});
it("uses the Vertex publisher directory and excludes non-chat models", async () => {
  const result = await discoverProviderModels({
    baseUrl: "https://aiplatform.googleapis.com/v1/projects/example/locations/us",
    providerType: "openai-compatible",
    apiKey: "fixture",
    fetchImpl: async url => {
      assert.equal(
        String(url),
        "https://aiplatform.googleapis.com/v1beta1/publishers/google/models",
      );
      return Response.json({
        publisherModels: ["gemini-next", "gemini-embedding", "other"].map(id => ({
          name: "publishers/google/models/" + id,
          inputTokenLimit: 12000,
          outputTokenLimit: 2560,
        })),
      });
    },
  });
  assert.deepEqual(result.models, ["gemini-next"]);
  assert.equal(result.modelCapabilities["gemini-next"].maxInputTokens, 12000);
  assert.equal(result.modelCapabilities["gemini-next"].maxOutputTokens, 2560);
});

it("ignores a delayed catalog after an in-place endpoint or source change", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.studio = {
    type: "openai-compatible",
    baseUrl: "https://first.test/v1",
    apiKey: "fixture",
    models: ["original"],
  };
  const profile = config.providers.studio;
  let resolveOld!: (response: Response) => void;
  const old = new Promise<Response>(resolve => {
    resolveOld = resolve;
  });
  const stale = refreshCatalog(config, "studio", 1500, () => old);
  profile.baseUrl = "https://second.test/v1";
  const updated = await refreshCatalog(
    config,
    "studio",
    1500,
    async () => Response.json({ data: [{ id: "new" }] }),
  );
  resolveOld(Response.json({ data: [{ id: "old" }] }));
  assert.equal(updated, true);
  assert.equal(await stale, false);
  assert.deepEqual(profile.models, ["new"]);
  profile.baseUrl = "https://third.test/v1";
  const late = refreshCatalog(
    config,
    "studio",
    1500,
    async () => Response.json({ data: [{ id: "late" }] }),
  );
  profile.modelSource = "manual";
  assert.equal(await late, false);
  assert.deepEqual(profile.models, ["new"]);
});

it("honors mandatory reasoning in flag-based catalogs", () => {
  assert.deepEqual(
    catalogEfforts({
      reasoning: { mandatory: true },
      reasoning_efforts: { none: true, high: true },
    }),
    ["high"],
  );
});
