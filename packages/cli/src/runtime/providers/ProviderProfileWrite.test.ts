import { ProviderProfileSchema } from "@cobun-oven/config";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { saveProviderProfile, resolveCredentialSlot } from "./ProviderProfileWrite.js";

const profile = ProviderProfileSchema.parse({
  id: "gateway",
  name: "Gateway",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  config: { type: "openai-compatible", apiKeyEnv: "GATEWAY_KEY" },
});

describe("provider profile writes", () => {
  it("allocates a distinct credential slot only for a collision with another profile", () => {
    const store = { list: () => [profile] };
    expect(resolveCredentialSlot(store, profile.id, "GATEWAY_KEY")).toBe("GATEWAY_KEY");
    expect(resolveCredentialSlot(store, "another", "GATEWAY_KEY")).toMatch(/^COBUN_PROFILE_/);
  });
  it.each([undefined, "old"])(
    "restores prior credential state after a failed metadata write (%s)",
    previous => {
      const keys = new Map<string, string>();
      if (previous) keys.set("GATEWAY_KEY", previous);
      const credentials = {
        getSecret: (id: string) => keys.get(id) ?? null,
        storeSecret: (id: string, value: string) => {
          keys.set(id, value);
        },
        deleteSecret: (id: string) => keys.delete(id),
      };
      const store = {
        upsert() {
          throw new Error("metadata write failed");
        },
      };
      expect(() => saveProviderProfile(store, credentials, profile, true, "replacement")).toThrow(
        "metadata write failed",
      );
      expect(keys.get("GATEWAY_KEY")).toBe(previous);
    },
  );
});
