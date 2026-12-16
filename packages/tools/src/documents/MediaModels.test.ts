import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, ProviderProfileStore, type ProviderConfig } from "@cobun-oven/config";
import { expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { mediaModelOptions } from "./MediaModels.js";
import { mediaService } from "./MediaGeneration.js";
import { createDefaultToolRegistry, refreshMediaTools } from "../defaultRegistry.js";

it("isolates generation choices, model regions and credentials from the chat account", () => {
  const root = mkdtempSync(join(tmpdir(), "media-models-"));
  try {
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);
    const config = structuredClone(DEFAULT_CONFIG);
    const store = new ProviderProfileStore();
    const add = (id: string, profile: ProviderConfig) => {
      store.upsert({ id, name: id, config: profile });
      config.providers[id] = { ...profile, apiKey: id + "-fixture" };
    };
    const provider = "google-cloud";
    const cloud = {
      ...config.providers[provider],
      baseUrl: "https://aiplatform.googleapis.com/v1/projects/demo/locations/global",
    };
    add(provider, cloud);
    add("gateway", {
      type: "openai-compatible",
      baseUrl: "https://gateway.invalid/v1",
      apiKeyEnv: "GATEWAY_TEST",
      models: ["gpt-image-1", "vision", "veo-3", "alias", "hidden"],
      modelCapabilities: {
        vision: { inputModalities: ["image"] },
        alias: { kind: "image" },
        hidden: { kind: "image" },
      },
      hiddenModels: ["hidden"],
    });
    const options = mediaModelOptions(config, store.read());
    expect(options.image.filter(item => item.provider === "gateway").map(item => item.model))
      .toEqual(["gpt-image-1", "alias"]);
    expect(options.video.filter(item => item.provider === "gateway").map(item => item.model))
      .toEqual(["veo-3"]);
    store.setConversationModel("recentConversationModel", {
      provider: "deepseek",
      model: "deepseek-flash",
    });
    store.setConversationModel("videoModel", { provider, model: "veo-3.1-fast-generate-001" });
    store.setConversationModel("imageModel", { provider, model: "gemini-3.1-flash-image" });
    expect(mediaService("image", config)?.config.base).toBe(cloud.baseUrl);
    expect(mediaService("video", config)?.config.base).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1/projects/demo/locations/us-central1",
    );
    store.setConversationModel("imageModel", { provider: "gateway", model: "alias" });
    expect(mediaService("image", config)?.key()).toBe("gateway-fixture");
    const service = mediaService("video", config);
    expect(service?.key()).toBe("google-cloud-fixture");
    const registry = createDefaultToolRegistry();
    refreshMediaTools(registry, config);
    expect(registry.get("generate_video")?.description).toContain("veo-3.1-fast-generate-001");
    config.providers[provider].baseUrl = "https://aiplatform.googleapis.com.invalid/v1";
    vi.stubEnv("COBUN_VIDEO_BASE_URL", "https://fallback.invalid/v1");
    expect(service?.key()).toBeUndefined();
    expect(mediaService("video", config)).toBeUndefined();
    refreshMediaTools(registry, config);
    expect(registry.get("generate_video")).toBeUndefined();
    add(provider, { ...cloud, baseUrl: cloud.baseUrl.replace("demo", "other") });
    expect(store.read().videoModel).toBeUndefined();
    expect(store.read().imageModel?.model).toBe("alias");
    store.delete("gateway");
    expect(store.read().imageModel).toBeUndefined();
    expect(store.read().recentConversationModel?.provider).toBe("deepseek");
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
