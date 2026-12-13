import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { WORKSPACE_ROUTES } from "../workspace-protocol/Routes.js";
import { createAuthenticatedApi } from "./WebUiClientTransport.js";

function harness(receiptTimeoutMs?: number) {
  let bearer = false;
  const fetchImpl = vi.fn<typeof fetch>();
  const recover = vi.fn(async () => {
    bearer = false;
    return true;
  });
  const api = createAuthenticatedApi({
    getToken: () => "fixture-token",
    getUseBearer: () => bearer,
    setUseBearer: (value) => {
      bearer = value;
    },
    recoverAuthenticatedSession: recover,
    accessExpired: "Access expired",
    fetchImpl,
    receiptTimeoutMs,
  }, WORKSPACE_ROUTES);
  return { api, fetchImpl, recover };
}
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("authenticated browser API", () => {
  it("shows a pairing code before the final login result and still surfaces a refusal", async () => {
    const { api, fetchImpl } = harness();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
      },
    });
    fetchImpl.mockResolvedValueOnce(
      new Response(body, {
        headers: { "Content-Type": "application/json", "X-CoBun-Pairing-Code": "DEMO-1234" },
      }),
    );
    const code = vi.fn();
    const result = api("manageProvider", {
      json: { action: "oauth-login", providerId: "minimax" },
      onDeviceCode: code,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(code).toHaveBeenCalledWith("DEMO-1234");
    stream.enqueue(new TextEncoder().encode(' {"ok":false,"message":"Cancelled"}'));
    stream.close();
    await expect(result).rejects.toThrow("Cancelled");
  });
  it("keeps credentials local and uses the named route and refuses arbitrary destinations", async () => {
    const { api, fetchImpl } = harness();
    fetchImpl.mockResolvedValueOnce(json({ ok: true }));
    await api("status");
    const options = fetchImpl.mock.calls[0]![1]!;
    expect(options.credentials).toBe("same-origin");
    expect(fetchImpl.mock.calls[0]![0]).toBe("/api/status");
    expect(options.method).toBe("GET");
    expect(new Headers(options.headers).get("Accept")).toBe("application/json");
    await expect(api("https://other.example/api/status" as never)).rejects.toThrow(
      "Unknown CoBun workspace route",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("recovers a lost acknowledgement by reading the original turn without repeating the write", async () => {
    const { api, fetchImpl } = harness();
    const turn = { turnId: "original_turn", sessionId: "original-session" };
    fetchImpl.mockRejectedValueOnce(new TypeError("Connection closed")).mockResolvedValueOnce(
      json({ ok: true, ...turn, status: "completed" }),
    );
    expect(await api("sendChat", { json: { prompt: "once", ...turn } })).toMatchObject({
      ...turn,
      status: "completed",
      replayed: true,
    });
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ["/api/chat", "POST"],
      ["/api/turn?turnId=original_turn&sessionId=original-session", "GET"],
    ]);
  });
  it("checks the original receipt after an admission timeout without posting twice", async () => {
    const { api, fetchImpl } = harness(10);
    const turn = { turnId: "timed_out_id", sessionId: "session" };
    fetchImpl.mockImplementationOnce(async (_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    })).mockResolvedValueOnce(json({ ...turn, status: "completed" }));
    await expect(api("startTask", { json: { action: "plan", ...turn } })).resolves.toMatchObject({
      replayed: true,
      ...turn,
    });
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
  });
  it("validates the session, ID and outcome even when an intermediary returns HTTP success", async () => {
    const { api, fetchImpl } = harness();
    const turn = { turnId: "unchanged_id", sessionId: "session" };
    fetchImpl.mockResolvedValueOnce(json({ ok: true, ...turn, status: "bogus" }))
      .mockResolvedValueOnce(json({ ...turn, sessionId: "other", status: "running" }));
    await expect(api("sendChat", { json: { ...turn, prompt: "once" } })).rejects.toThrow(
      "invalid turn receipt",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("checks the receipt on a gateway failure but honors an explicit caller abort", async () => {
    const { api, fetchImpl } = harness();
    const turn = { turnId: "gateway_failure", sessionId: "session" };
    fetchImpl.mockResolvedValueOnce(json({}, 502)).mockResolvedValueOnce(
      json({ ...turn, status: "running" }),
    );
    await expect(api("sendChat", { json: turn })).resolves.toMatchObject({
      replayed: true,
      ...turn,
    });
    const controller = new AbortController();
    fetchImpl.mockImplementationOnce(async () => {
      controller.abort();
      throw new TypeError("cancelled");
    });
    await expect(api("sendChat", { json: turn, signal: controller.signal })).rejects.toThrow(
      "cancelled",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
  it("recovers expired cookies once without losing the original request", async () => {
    const { api, fetchImpl, recover } = harness();
    fetchImpl
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ ok: true }));
    await expect(
      api("inputQueue", { json: { action: "clear" } }),
    ).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(recover).toHaveBeenCalledOnce();
    expect(
      new Headers(fetchImpl.mock.calls[1]![1]!.headers).get("Authorization"),
    ).toBe("Bearer fixture-token");
    for (const [, options] of fetchImpl.mock.calls)
      expect(options?.body).toBe('{"action":"clear"}');
  });
  it("returns an actionable error after bounded authentication retries", async () => {
    const { api, fetchImpl, recover } = harness();
    fetchImpl.mockImplementation(async () => json({}, 401));
    await expect(api("status")).rejects.toMatchObject({
      message: "Access expired",
      status: 401,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(recover).toHaveBeenCalledOnce();
  });
  it.each([null, [], "invalid", 7])(
    "rejects invalid JSON envelopes: %j",
    async (value) => {
      const { api, fetchImpl } = harness();
      fetchImpl.mockResolvedValueOnce(json(value));
      await expect(api("status")).rejects.toThrow(
        "invalid response envelope",
      );
    },
  );
  it("retains project recovery codes without trusting structured error text", async () => {
    const { api, fetchImpl } = harness();
    fetchImpl.mockResolvedValueOnce(
      json(
        { ok: false, error: { private: "data" }, errorCode: "unavailable" },
        409,
      ),
    );
    await expect(api("changeProject", { json: { action: "pick" } })).rejects.toMatchObject({
      message: "Request failed",
      projectErrorCode: "unavailable",
      status: 409,
    });
  });
  it("retries every cookie request with bearer when several requests overlap", async () => {
    const { api, fetchImpl, recover } = harness();
    fetchImpl.mockImplementation(async (_, options) =>
      new Headers(options?.headers).has("Authorization")
        ? json({ ok: true })
        : json({}, 401)
    );
    await expect(Promise.all([api("status"), api("settings")])).resolves.toEqual([
      { ok: true },
      { ok: true },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(recover).not.toHaveBeenCalled();
  });

  it("encodes attachment queries and keeps the upload body's media type", async () => {
    const { api, fetchImpl } = harness();
    const upload = new Blob(["image"], { type: "image/png" });
    fetchImpl.mockResolvedValueOnce(json({ ok: true }));
    await api("uploadAttachment", { query: { name: "图 & 草稿.png" }, upload });
    const [url, options] = fetchImpl.mock.calls[0]!;
    expect(new URL(String(url), "http://127.0.0.1").searchParams.get("name")).toBe("图 & 草稿.png");
    expect(options?.method).toBe("POST");
    expect(options?.body).toBe(upload);
    expect(new Headers(options?.headers).get("Content-Type")).toBe("image/png");
  });

  it("rejects a response served as an HTML page", async () => {
    const { api, fetchImpl } = harness();
    fetchImpl.mockResolvedValueOnce(new Response("<html>not JSON</html>", {
      headers: { "Content-Type": "text/html" },
    }));
    await expect(api("status")).rejects.toThrow("invalid response envelope");
  });
});
