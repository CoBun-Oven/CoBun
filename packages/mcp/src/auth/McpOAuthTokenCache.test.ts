import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { McpOAuthTokenCache } from "./McpOAuthTokenCache.js";

describe("McpOAuthTokenCache", () => {
  it("coalesces a refresh and lets each request cancel independently", async () => {
    const cache = new McpOAuthTokenCache();
    const abandoned = new AbortController();
    const continuing = new AbortController();
    const load = vi.fn(async () => ({ accessToken: "shared", expiresAt: Date.now() + 60_000 }));

    const first = cache.authorization(load, abandoned.signal);
    const second = cache.authorization(load, continuing.signal);
    abandoned.abort();

    await expect(first).rejects.toThrow();
    await expect(second).resolves.toBe("Bearer shared");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("retains a newer token when older requests return unauthorized", async () => {
    const cache = new McpOAuthTokenCache();
    const { signal } = new AbortController();
    const load = vi.fn(async () => ({ accessToken: "new-token", expiresAt: Date.now() + 60_000 }));
    load.mockResolvedValueOnce({ accessToken: "old-token", expiresAt: Date.now() + 60_000 });

    const old = await cache.authorization(load, signal);
    cache.rejectAuthorization(old);
    await expect(cache.authorization(load, signal)).resolves.toBe("Bearer new-token");
    cache.rejectAuthorization(old);
    await expect(cache.authorization(load, signal)).resolves.toBe("Bearer new-token");
    expect(load).toHaveBeenCalledTimes(2);
  });
});
