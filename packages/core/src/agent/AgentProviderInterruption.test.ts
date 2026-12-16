import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { AnthropicCompatibleProvider, OpenAICompatibleProvider } from "@cobun-oven/model-providers";
import { SessionStore } from "@cobun-oven/session";
import { AgentLoop } from "./AgentLoop.js";
import { expect, it } from "../../../../scripts/testing/support.mjs";

for (const cut of [
  "before headers",
  "after headers",
  "after text",
  "after receipt",
  "corrected receipt",
  "provisional receipt only",
  "finish-frame receipt timeout",
  "tool after finish",
  "partial tool before disconnect",
  "complete tool before disconnect",
  "unterminated finish",
  "finish line without event separator",
  "multiline event",
  "no receipt",
  "zero receipt",
  "rate limit",
  "daily quota",
  "long cooldown",
]) {
  it("preserves task history and charges at the HTTP boundary: " + cut, async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-model-cut-"));
    const config = structuredClone(DEFAULT_CONFIG);
    config.tools.mcp.enabled = false;
    config.models.default = "quality-fixture";
    config.models.coder = "quality-fixture";
    config.models.fast = "fast-fixture";
    config.pricing["quality-fixture"] = config.pricing["fast-fixture"] = {
      inputCostPer1M: 1,
      outputCostPer1M: 10,
    };
    let requests = 0;
    const server = createServer((request, response) => {
      request.resume();
      requests++;
      if (cut === "before headers") {
        response.destroy();
        return;
      }
      if (cut === "daily quota" || cut === "long cooldown") {
        response.writeHead(429, { "Retry-After": cut === "daily quota" ? "0" : "61" }).end(
          JSON.stringify({
            error: {
              message: cut === "daily quota"
                ? "Rate limit exceeded: free-models-per-day"
                : "busy",
            },
          }),
        );
        return;
      }
      if (cut === "rate limit" && requests === 1) {
        response.writeHead(429, { "Retry-After": "0" }).end("temporarily busy");
        return;
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.flushHeaders();
      if (cut === "after headers") return; // Wait for the provider's inactivity timeout.
      const chunk = (data: unknown) => response.write("data: " + JSON.stringify(data) + "\n\n");
      if (cut === "provisional receipt only")
        chunk({
          choices: [{ delta: { content: "early " } }],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        });
      if (cut === "multiline event")
        response.write(
          'data: {"id":"test-request",\rdata: "choices":[{"delta":{"content":"observed reply"}}]}\r\r',
        );
      else chunk({ id: "test-request", choices: [{ delta: { content: "observed reply" } }] });
      if (cut === "finish line without event separator") {
        response.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n');
        return;
      }
      if (cut === "unterminated finish") {
        response.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}');
        return;
      }
      if (cut === "after text") {
        response.end();
        return;
      }
      const toolDelta = {
        index: 0,
        id: "write-once",
        function: {
          name: "write_file",
          arguments: cut === "partial tool before disconnect"
            ? '{"path":"observed'
            : JSON.stringify({ path: "observed.txt", content: "changed" }),
        },
      };
      if (cut === "partial tool before disconnect" || cut === "complete tool before disconnect") {
        chunk({ choices: [{ delta: { tool_calls: [toolDelta] } }] });
        response.end();
        return;
      }
      const hasFinishUsage = cut === "corrected receipt" || cut === "finish-frame receipt timeout";
      chunk({
        choices: [{ delta: {}, finish_reason: "stop" }],
        ...(hasFinishUsage
          ? { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }
          : {}),
      });
      if (cut === "finish-frame receipt timeout") return;
      if (cut === "tool after finish" && requests === 1)
        chunk({ choices: [{ delta: { tool_calls: [toolDelta] } }] });
      if (cut !== "no receipt" && cut !== "provisional receipt only")
        chunk({
          choices: [],
          usage: {
            prompt_tokens: cut === "zero receipt" ? 0 : 40,
            completion_tokens: cut === "zero receipt" ? 0 : 10,
          },
        });
      if (cut === "after receipt") return; // Billing is final even though the transport times out.
      response.end("data: [DONE]\n\n");
    });
    let loop: AgentLoop | undefined;
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Missing HTTP test port");
      const provider = new OpenAICompatibleProvider("fixture", "http://127.0.0.1:" + address.port, {
        disablePreheat: true,
        maxRetries: 2,
        streamTimeoutMs: 250,
      });
      loop = AgentLoop.initialize(
        cwd,
        config,
        provider,
        "diagnose this request",
        { askApproval: async () => false, showText() {}, showDiff() {} },
        { nonInteractive: true, disableMcp: true },
      );
      const result = await loop.run();
      const success = [
        "no receipt",
        "zero receipt",
        "rate limit",
        "multiline event",
        "corrected receipt",
        "provisional receipt only",
      ].includes(cut);
      expect(result.status).toBe(success ? "completed" : "failed");
      expect(requests).toBe(cut === "rate limit" ? 2 : 1);
      if (cut === "daily quota")
        expect(result).toMatchObject({ error: { code: "provider_error" } });
      expect(existsSync(join(cwd, "observed.txt"))).toBe(false);
      const store = new SessionStore(cwd);
      const session = store.getSession(loop.getSessionId())!;
      const missing = [
        "before headers",
        "after headers",
        "partial tool before disconnect",
        "complete tool before disconnect",
        "after text",
        "unterminated finish",
        "finish line without event separator",
        "no receipt",
        "provisional receipt only",
      ].includes(cut);
      expect(session.costEstimateKnown).toBe(!missing);
      if (missing) expect(session.pendingCostEstimate).toBeGreaterThan(0);
      else expect(session.pendingCostEstimate).toBe(0);
      if (cut === "finish-frame receipt timeout" || cut === "provisional receipt only") {
        expect(session.totalInputTokens).toBe(3);
        expect(session.totalOutputTokens).toBe(2);
      }
      if (
        ["after receipt", "rate limit", "multiline event", "corrected receipt", "tool after finish"]
          .includes(cut)
      ) {
        expect(session.totalCostEstimate).toBeCloseTo(0.00014, 8);
        expect(session.totalInputTokens).toBe(40);
        expect(session.totalOutputTokens).toBe(10);
      }
      const history = store.getHistory(loop.getSessionId());
      expect(history.filter(message => message.role === "tool")).toHaveLength(0);
      const replies = history.filter(m => m.role === "assistant");
      if (
        [
          "after text",
          "partial tool before disconnect",
          "complete tool before disconnect",
          "tool after finish",
          "finish-frame receipt timeout",
          "after receipt",
          "unterminated finish",
          "finish line without event separator",
        ].includes(cut)
      ) {
        expect(replies).toHaveLength(1);
        expect(replies[0]).toMatchObject({
          content: [{ type: "text", text: "observed reply" }],
          metadata: { incomplete: true, providerRequestId: "test-request" },
        });
      }
      if (cut === "before headers" || cut === "after headers") expect(replies).toHaveLength(0);
    } finally {
      await loop?.dispose();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

for (const Provider of [AnthropicCompatibleProvider, OpenAICompatibleProvider]) {
  it(Provider.name + " reports ambiguous delivery when a JSON response stalls", async () => {
    let requests = 0;
    const server = createServer((request, response) => {
      request.resume();
      requests++;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.write('{"partial":');
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Missing HTTP test port");
      const provider = new Provider("fixture", "http://127.0.0.1:" + address.port, {
        disablePreheat: true,
        maxRetries: 2,
        streamTimeoutMs: 100,
      });
      const events = [];
      for await (const event of provider.chat({ model: "fixture", messages: [], stream: false }))
        events.push(event);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "error",
        error: { code: "TIMEOUT", delivery: "uncertain" },
      });
      expect(requests).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

it("keeps a streamed task reply as interrupted and never dispatches a tool from an uncommitted batch", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-tool-before-eof-"));
  const config = structuredClone(DEFAULT_CONFIG);
  config.tools.mcp.enabled = false;
  const provider = new OpenAICompatibleProvider("fixture", "http://127.0.0.1", {
    disablePreheat: true,
  });
  let requests = 0;
  provider.chat = async function*() {
    requests++;
    yield { type: "text_delta", text: "I will write the file." };
    yield {
      type: "tool_call",
      toolCall: {
        id: "write-once",
        name: "write_file",
        arguments: JSON.stringify({ path: "observed.txt", content: "changed" }),
      },
    };
    yield {
      type: "usage",
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      final: true,
    };
  };
  let loop: AgentLoop | undefined;
  try {
    loop = AgentLoop.initialize(
      cwd,
      config,
      provider,
      "write the requested file",
      { askApproval: async () => true, showText() {}, showDiff() {} },
      { nonInteractive: true, disableMcp: true },
    );
    const result = await loop.run();
    expect(result.status).toBe("failed");
    expect(requests).toBe(1);
    expect(existsSync(join(cwd, "observed.txt"))).toBe(false);
    const store = new SessionStore(cwd);
    const replies = store.getHistory(loop.getSessionId()).filter(m => m.role === "assistant");
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({
      content: [{ type: "text", text: "I will write the file." }],
      metadata: { completionStatus: "interrupted" },
    });
    expect(store.getSession(loop.getSessionId())).toMatchObject({
      totalInputTokens: 10,
      totalOutputTokens: 5,
    });
  } finally {
    await loop?.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});
