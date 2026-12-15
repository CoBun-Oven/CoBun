import { tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { ProviderProfileStore } from "./ProviderProfiles.js";

describe("ProviderProfileStore", () => {
  let cobunDir: string;

  beforeEach(() => {
    cobunDir = mkdtempSync(join(tmpdir(), "cobun-providers-test-"));
  });

  afterEach(() => {
    rmSync(cobunDir, { recursive: true, force: true });
  });

  it("does not let a competing process replace another conversation preference", () => {
    const store = new ProviderProfileStore({ cobunDir });
    const fixed = { provider: "alpha", model: "a" };
    const recent = { provider: "beta", model: "b" };
    store.setConversationModel("newConversationModel", fixed);
    const release = tryAcquireLocalWriterLock(join(cobunDir, "providers.sqlite"))!;
    try {
      expect(() => store.setConversationModel("recentConversationModel", recent)).toThrow(
        /saving preferences/,
      );
      expect(store.read().recentConversationModel).toBeUndefined();
    } finally {
      release();
    }
    store.setConversationModel("recentConversationModel", recent);
    expect(store.read()).toMatchObject({
      newConversationModel: fixed,
      recentConversationModel: recent,
    });
  });

  it("stores provider metadata, selects it, and deletes it", () => {
    const store = new ProviderProfileStore({ cobunDir, platform: "linux" });
    store.upsert({
      id: "tokendance",
      name: "TokenDance",
      config: {
        type: "openai-compatible",
        baseUrl: "https://tokendance.space/gateway/v1",
        apiKeyEnv: "TOKENDANCE_API_KEY",
        models: ["deepseek-flash", "deepseek-v4-pro"],
      },
    });
    store.setActive("tokendance");

    expect(store.read()).toMatchObject({
      activeProvider: "tokendance",
      profiles: [
        expect.objectContaining({ id: "tokendance", name: "TokenDance" }),
      ],
    });
    expect(
      readFileSync(join(cobunDir, "providers.json"), "utf8"),
    ).not.toContain("sk-private");

    expect(store.delete("tokendance")?.id).toBe("tokendance");
    expect(store.read()).toEqual({ version: 1, profiles: [] });
  });

  it("rejects unsafe IDs and unknown active providers", () => {
    const store = new ProviderProfileStore({ cobunDir, platform: "linux" });
    expect(() =>
      store.upsert({
        id: "../unsafe",
        name: "Unsafe",
        config: { type: "openai-compatible" },
      })
    ).toThrow();
    expect(() => store.setActive("missing")).toThrow(
      "Provider profile not found",
    );
  });

  it("migrates unversioned metadata and recovers the last good snapshot", () => {
    const profilePath = join(cobunDir, "providers.json");
    writeFileSync(profilePath, JSON.stringify({ profiles: [] }), "utf8");
    const store = new ProviderProfileStore({ cobunDir, platform: "linux" });
    expect(store.read()).toEqual({ version: 1, profiles: [] });

    store.upsert({
      id: "deepseek",
      name: "DeepSeek",
      config: { type: "openai-compatible" },
    });
    store.setActive("deepseek");
    writeFileSync(profilePath, "{broken", "utf8");

    expect(store.read().profiles).toEqual([
      expect.objectContaining({ id: "deepseek" }),
    ]);
  });

  it("refuses an unsafe backup without changing the active profile file", () => {
    const store = new ProviderProfileStore({ cobunDir, platform: "linux" });
    store.upsert({
      id: "first",
      name: "First",
      config: { type: "openai-compatible" },
    });
    const profilePath = join(cobunDir, "providers.json");
    const before = readFileSync(profilePath, "utf8");
    mkdirSync(`${profilePath}.bak`);

    expect(() =>
      store.upsert({
        id: "second",
        name: "Second",
        config: { type: "openai-compatible" },
      })
    ).toThrow("regular file");
    expect(readFileSync(profilePath, "utf8")).toBe(before);
  });

  it("bounds profile snapshots and falls back to a valid backup", () => {
    const store = new ProviderProfileStore({ cobunDir, platform: "linux" });
    store.upsert({
      id: "safe",
      name: "Safe",
      config: { type: "openai-compatible" },
    });
    store.setActive("safe");
    const profilePath = join(cobunDir, "providers.json");
    writeFileSync(profilePath, "x".repeat(1024 * 1024 + 1));

    expect(store.read()).toMatchObject({
      profiles: [expect.objectContaining({ id: "safe" })],
    });
  });

  it("keeps the previous active profile if a catalog would exceed the storage limit", () => {
    const store = new ProviderProfileStore({ cobunDir, platform: "linux" });
    store.upsert(
      { id: "safe", name: "Safe", config: { type: "openai-compatible" } },
      { activate: true },
    );
    expect(() =>
      store.upsert(
        {
          id: "oversized",
          name: "Oversized",
          config: {
            type: "openai-compatible",
            models: Array.from({ length: 1000 }, (_, index) => `${index}`.padEnd(1024, "模")),
          },
        },
        { activate: true },
      )
    ).toThrow("storage limit");
    expect(store.read()).toMatchObject({ activeProvider: "safe", profiles: [{ id: "safe" }] });
    expect(store.get("oversized")).toBeUndefined();
  });
});
