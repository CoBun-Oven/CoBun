import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { ConfigSchema, type CoBunConfig } from "@cobun-oven/config";
import { ToolRegistry } from "@cobun-oven/tools";
import { McpRuntimeManager, type McpRuntimeClient } from "./McpRuntimeManager.js";
import type { MCPInteractionHandlers } from "@cobun-oven/mcp";

function serverConfig(): CoBunConfig["mcpServers"][string] {
  return ConfigSchema.parse({
    mcpServers: {
      fixture: {
        transport: "stdio",
        command: "example-mcp",
        args: [],
        env: {},
        inheritEnv: [],
        tools: { lookup: { risk: "read" } },
        recovery: {
          enabled: true,
          maxAttempts: 3,
          windowMs: 10_000,
          initialBackoffMs: 25,
          maxBackoffMs: 50,
        },
      },
    },
  }).mcpServers.fixture;
}

function mockClient(options?: {
  startError?: Error;
  duplicateTools?: boolean;
  state?: { connected: boolean; recoveryCount: number };
}): McpRuntimeClient {
  const state = options?.state ?? { connected: true, recoveryCount: 0 };
  const tools = [
    {
      name: "lookup",
      description: "Look up a value",
      inputSchema: {},
    },
  ];
  return {
    start: vi.fn(async () => {
      if (options?.startError) throw options.startError;
      state.connected = true;
      return options?.duplicateTools ? [...tools, ...tools] : tools;
    }),
    callTool: vi.fn(async () => ({ content: [], isError: false })),
    stop: vi.fn(async () => undefined),
    reconnect: vi.fn(async () => {
      state.connected = true;
      state.recoveryCount += 1;
      return tools;
    }),
    getRuntimeHealth: () => ({
      connected: state.connected,
      recoveryCount: state.recoveryCount,
    }),
  };
}

describe("McpRuntimeManager", () => {
  it("preserves the entire old snapshot when late discovery fails, then swaps only changed entries", async () => {
    const registry = new ToolRegistry();
    const client = mockClient();
    client.getServerCapabilities = () => ({
      tools: true,
      resources: true,
      prompts: true,
      tasks: false,
      resourceSubscriptions: false,
      resourceListChanged: false,
      toolListChanged: false,
      promptListChanged: false,
      elicitation: false,
      sampling: false,
    });
    client.listResources = async () => [{ uri: "docs://one", name: "one", description: "" }];
    client.listPrompts = async () => [{ name: "original", description: "", arguments: [] }];
    const manager = new McpRuntimeManager(registry, () => client);
    await manager.start({ docs: serverConfig() }, () => {});
    const tool = registry.get("mcp__docs__lookup")!;
    const reader = registry.get("mcp__docs__read_resource");
    const initial = registry.registration(tool.name);
    manager.listPrompts()[0].prompt.name = "mutated";
    client.listTools = async () => [{ name: "search", description: "new", inputSchema: {} }];
    client.listPrompts = async () => {
      throw Error("prompt discovery failed");
    };
    try {
      expect((await manager.refreshCatalogs())[0].status).toBe("degraded");
      expect(registry.registration(tool.name)).toBe(initial);
      expect(registry.get("mcp__docs__search")).toBeUndefined();
      expect(registry.get("mcp__docs__read_resource")).toBe(reader);
      expect(manager.listPrompts()[0].prompt.name).toBe("original");
      client.listPrompts = async () => [];
      expect((await manager.refreshCatalogs())[0].status).toBe("healthy");
      expect(registry.get(tool.name)).toBeUndefined();
      expect(registry.get("mcp__docs__read_resource")).toBe(reader);
      expect(manager.listPrompts()).toEqual([]);
      expect(await tool.execute({}, { cwd: process.cwd(), sessionId: "s" })).toMatchObject({
        failure: { code: "mcp_not_sent" },
      });
      expect(client.callTool).not.toHaveBeenCalled();
    } finally {
      await manager.stop();
    }
  });

  it("serializes discovery and never unregisters a replacement owned by a different host", async () => {
    const registry = new ToolRegistry(), client = mockClient();
    const manager = new McpRuntimeManager(registry, () => client);
    await manager.start({ docs: serverConfig() }, () => {});
    const name = "mcp__docs__lookup", tool = registry.get(name)!;
    const identity = registry.registration(name);
    let release!: () => void, begin!: () => void;
    const waiting = new Promise<void>(resolve => {
      release = resolve;
    });
    const started = new Promise<void>(resolve => {
      begin = resolve;
    });
    let calls = 0;
    client.listTools = async () => {
      if (++calls === 1) {
        begin();
        await waiting;
      }
      return [{ name: "lookup", description: "Look up a value", inputSchema: {} }];
    };
    const first = manager.refreshCatalogs();
    await started;
    const second = manager.refreshCatalogs();
    expect(calls).toBe(1);
    release();
    await Promise.all([first, second]);
    expect(calls).toBe(2);
    expect(registry.registration(name)).toBe(identity);
    registry.register(tool, { replace: true });
    const hostIdentity = registry.registration(name);
    expect((await manager.refreshCatalogs())[0].status).toBe("degraded");
    await manager.stop();
    expect(registry.registration(name)).toBe(hostIdentity);
  });

  it("rejects an approved call if recovery changes its contract", async () => {
    const state = { connected: true, recoveryCount: 0 },
      registry = new ToolRegistry(),
      client = mockClient({ state });
    client.reconnect = async () => {
      state.connected = true;
      return [{ name: "lookup", description: "different", inputSchema: { type: "object" } }];
    };
    const manager = new McpRuntimeManager(registry, () => client);
    await manager.start({ docs: serverConfig() }, () => {});
    const approved = registry.get("mcp__docs__lookup")!;
    state.connected = false;
    try {
      const result = await approved.execute({}, { cwd: process.cwd(), sessionId: "s" });
      expect(result.failure).toMatchObject({
        code: "mcp_not_sent",
        details: { executionStarted: false },
      });
      expect(client.callTool).not.toHaveBeenCalled();
      expect(registry.get(approved.name)).not.toBe(approved);
    } finally {
      await manager.stop();
    }
  });

  it("keeps one reconnect alive when the first of two waiting callers cancels", async () => {
    const state = { connected: true, recoveryCount: 0 },
      registry = new ToolRegistry(),
      client = mockClient({ state });
    const manager = new McpRuntimeManager(registry, () => client);
    await manager.start({ docs: serverConfig() }, () => {});
    const tool = registry.get("mcp__docs__lookup")!;
    const ctx = { cwd: process.cwd(), sessionId: "s" };
    const cancel = new AbortController();
    state.connected = false;
    try {
      const first = tool.execute({}, { ...ctx, abortSignal: cancel.signal });
      const second = tool.execute({}, ctx);
      cancel.abort();
      expect(await first).toMatchObject({ failure: { code: "mcp_not_sent" } });
      expect(await second).toMatchObject({ ok: true });
      expect(client.reconnect).toHaveBeenCalledOnce();
      expect(client.callTool).toHaveBeenCalledOnce();
    } finally {
      await manager.stop();
    }
  });

  it("keeps the remote read_resource tool distinct from a generated reader", async () => {
    const registry = new ToolRegistry(), client = mockClient();
    client.start = async () => [{
      name: "read_resource",
      description: "regular tool",
      inputSchema: {},
    }];
    client.listTools = async () => [];
    const manager = new McpRuntimeManager(registry, () => client);
    await manager.start({ docs: serverConfig() }, () => {});
    expect(registry.list()).toHaveLength(1);
    await manager.refreshCatalogs();
    expect(registry.list()).toHaveLength(0);
    await manager.stop();
  });

  it("keeps failed client shutdowns available for retry and stops every peer", async () => {
    const registry = new ToolRegistry();
    const first = mockClient(), second = mockClient();
    const failure = Error("fixture stop failed");
    first.stop = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
    const manager = new McpRuntimeManager(registry, name => name === "first" ? first : second);
    await manager.start({ first: serverConfig(), second: serverConfig() }, () => {});
    await expect(manager.stop()).rejects.toThrow();
    expect(second.stop).toHaveBeenCalledOnce();
    expect(registry.list()).toEqual([]);
    await manager.stop();
    expect(first.stop).toHaveBeenCalledTimes(2);
    expect(second.stop).toHaveBeenCalledOnce();
  });

  it("ignores a late list response from a retired server after replacement", async () => {
    const registry = new ToolRegistry();
    const retired = mockClient(), replacement = mockClient();
    let ready!: () => void;
    const started = new Promise<void>(resolve => {
      ready = resolve;
    });
    let finish!: () => void;
    retired.listTools = async () => {
      ready();
      await new Promise<void>(resolve => {
        finish = resolve;
      });
      return [{ name: "retired", description: "old", inputSchema: {} }];
    };
    let client = retired;
    const manager = new McpRuntimeManager(registry, () => client);
    await manager.start({ fixture: serverConfig() }, () => {});
    const refresh = manager.refreshCatalogs();
    await started;
    client = replacement;
    await manager.start({ fixture: serverConfig() }, () => {});
    finish();
    await refresh;
    try {
      expect(registry.list().map(t => t.name)).toEqual(["mcp__fixture__lookup"]);
      expect(manager.listHealth()[0].registeredTools).toBe(1);
    } finally {
      await manager.stop();
    }
  });

  it("waits for an in-flight handshake when shutdown is requested", async () => {
    const registry = new ToolRegistry(), client = mockClient();
    let ready!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => {
      ready = resolve;
    });
    const handshake = new Promise<void>(resolve => {
      finish = resolve;
    });
    const start = client.start;
    client.start = async () => {
      ready();
      await handshake;
      return start();
    };
    const manager = new McpRuntimeManager(registry, () => client);
    const opening = manager.start({ fixture: serverConfig() }, () => {});
    await started;
    const closing = manager.stop();
    finish();
    await Promise.all([opening, closing]);
    expect(client.stop).toHaveBeenCalledOnce();
    expect(registry.list()).toEqual([]);
    expect(manager.listHealth()).toEqual([]);
  });

  it("owns dynamic registrations for exactly one runtime", async () => {
    const registry = new ToolRegistry();
    const client = mockClient();
    const report = vi.fn();
    const manager = new McpRuntimeManager(registry, () => client);

    const result = await manager.start({ docs: serverConfig() }, report);

    expect(result).toEqual({
      startedServers: 1,
      registeredTools: 1,
      failures: [],
    });
    expect(registry.get("mcp__docs__lookup")?.risk).toBe("read");
    expect(
      registry
        .getDefinitions()
        .find((tool) => tool.name === "mcp__docs__lookup")?.inputJsonSchema,
    ).toEqual({});
    expect(report).toHaveBeenCalledWith(
      "  ✔ Registered MCP tool: mcp__docs__lookup (read)",
    );

    await manager.stop();

    expect(registry.get("mcp__docs__lookup")).toBeUndefined();
    expect(client.stop).toHaveBeenCalledOnce();
  });

  it("recovers a disconnected stdio server before the next tool call", async () => {
    const registry = new ToolRegistry();
    const state = { connected: true, recoveryCount: 0 };
    const client = mockClient({ state });
    const report = vi.fn();
    const manager = new McpRuntimeManager(registry, () => client);

    await manager.start({ docs: serverConfig() }, report);
    state.connected = false;
    const tool = registry.get("mcp__docs__lookup");
    expect(tool).toBeDefined();

    await expect(
      tool!.execute({}, { cwd: process.cwd(), sessionId: "session-recovery" }),
    ).resolves.toMatchObject({ ok: true });
    expect(client.reconnect).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith('  ✔ Recovered MCP server "docs".');
    await manager.stop();
  });

  it("passes server-attributed interaction handlers to every transport", async () => {
    const registry = new ToolRegistry();
    const client = mockClient();
    let received: MCPInteractionHandlers | undefined;
    const onRootsList = vi.fn(async () => ({ roots: [] }));
    const manager = new McpRuntimeManager(
      registry,
      (_serverName, _config, interactions) => {
        received = interactions;
        return client;
      },
      { interactions: { onRootsList } },
    );

    await manager.start({ docs: serverConfig() }, () => undefined);
    expect(received?.onRootsList).toBeTypeOf("function");
    await received?.onRootsList?.(
      { method: "roots/list", params: {} },
      new AbortController().signal,
    );
    expect(onRootsList).toHaveBeenCalledWith(
      expect.objectContaining({ method: "roots/list", serverName: "docs" }),
      expect.any(AbortSignal),
    );
    await manager.stop();
  });

  it("applies per-server interaction policy before advertising handlers", async () => {
    const registry = new ToolRegistry();
    const client = mockClient();
    let received: MCPInteractionHandlers | undefined;
    const manager = new McpRuntimeManager(
      registry,
      (_serverName, _config, interactions) => {
        received = interactions;
        return client;
      },
      {
        interactions: {
          onElicitation: vi.fn(async () => ({ action: "accept" })),
          onSampling: vi.fn(async () => ({ role: "assistant" })),
          onRootsList: vi.fn(async () => ({ roots: [] })),
        },
      },
    );

    await manager.start(
      {
        docs: {
          ...serverConfig(),
          interactions: { elicitation: false, sampling: true, roots: false },
        },
      },
      () => undefined,
    );
    expect(received?.onElicitation).toBeUndefined();
    expect(received?.onSampling).toBeTypeOf("function");
    expect(received?.onRootsList).toBeUndefined();
    await manager.stop();
  });

  it("retries only explicit failed startups once, keeping peers and the startup snapshot", async () => {
    const peer = mockClient();
    const offline = mockClient({ startError: Error("offline") });
    const replacement = mockClient();
    const attempts: string[] = [];
    const manager = new McpRuntimeManager(new ToolRegistry(), (name, config) => {
      if (name === "peer") return peer;
      attempts.push(config.command!);
      return attempts.length === 1 ? offline : replacement;
    });
    const config = serverConfig();
    await manager.start({ peer: serverConfig(), docs: config }, () => {});
    config.command = "changed";
    await manager.refreshCatalogs();
    await manager.refreshCatalogs("unknown");
    expect(attempts).toHaveLength(1);
    await Promise.all([manager.refreshCatalogs("docs"), manager.refreshCatalogs("docs")]);
    expect(attempts).toEqual(["example-mcp", "example-mcp"]);
    expect(manager.listHealth().map(entry => entry.status)).toEqual(["healthy", "healthy"]);
    expect(peer.stop).not.toHaveBeenCalled();
    await manager.stop();
    await manager.refreshCatalogs("docs");
    expect(attempts).toHaveLength(2);
    expect(replacement.stop).toHaveBeenCalledOnce();
  });

  it("does not duplicate a failed process whose shutdown is still pending", async () => {
    const client = mockClient({ startError: Error("offline") });
    let blocked = true;
    client.stop = async () => {
      if (blocked) throw Error("busy");
    };
    const manager = new McpRuntimeManager(new ToolRegistry(), () => client);
    await manager.start({ docs: serverConfig() }, () => {});
    expect((await manager.refreshCatalogs("docs"))[0].retryable).toBe(false);
    expect(client.start).toHaveBeenCalledOnce();
    blocked = false;
    await manager.stop();
  });

  it("isolates failed servers and reports a dense failure", async () => {
    const registry = new ToolRegistry();
    const failedClient = mockClient({ startError: new Error("not installed") });
    const report = vi.fn();
    const manager = new McpRuntimeManager(registry, () => failedClient);

    const result = await manager.start({ broken: serverConfig() }, report);

    expect(result.failures).toEqual([
      { serverName: "broken", message: "not installed" },
    ]);
    expect(result.startedServers).toBe(0);
    expect(failedClient.stop).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(
      '  ✖ Failed to start MCP server "broken": not installed',
    );
  });

  it("keeps starting other servers when client construction fails", async () => {
    const registry = new ToolRegistry();
    const healthy = mockClient();
    const manager = new McpRuntimeManager(registry, (serverName) => {
      if (serverName === "broken") throw new Error("invalid transport config");
      return healthy;
    });

    const result = await manager.start(
      { broken: serverConfig(), healthy: serverConfig() },
      () => undefined,
    );

    expect(result.startedServers).toBe(1);
    expect(result.failures).toEqual([
      { serverName: "broken", message: "invalid transport config" },
    ]);
    expect(registry.get("mcp__healthy__lookup")).toBeDefined();
    await manager.stop();
  });

  it("redacts credentials from startup failures", async () => {
    const registry = new ToolRegistry();
    const failedClient = mockClient({
      startError: new Error("Authorization: Bearer private-mcp-token"),
    });
    const report = vi.fn();
    const manager = new McpRuntimeManager(registry, () => failedClient);

    const result = await manager.start({ broken: serverConfig() }, report);

    expect(JSON.stringify(result)).not.toContain("private-mcp-token");
    expect(JSON.stringify(report.mock.calls)).not.toContain(
      "private-mcp-token",
    );
  });

  it("restarting removes stale tools and stops previous clients", async () => {
    const registry = new ToolRegistry();
    const first = mockClient();
    const second = mockClient();
    const clients = [first, second];
    const manager = new McpRuntimeManager(registry, () => clients.shift()!);

    await manager.start({ first: serverConfig() }, () => undefined);
    await manager.start({ second: serverConfig() }, () => undefined);

    expect(first.stop).toHaveBeenCalledOnce();
    expect(registry.get("mcp__first__lookup")).toBeUndefined();
    expect(registry.get("mcp__second__lookup")).toBeDefined();
  });

  it("refreshes a live tool catalog transactionally and reports health", async () => {
    const registry = new ToolRegistry();
    const base = mockClient();
    const client: McpRuntimeClient = {
      ...base,
      listTools: vi.fn(async () => [
        {
          name: "search",
          description: "Search current content",
          inputSchema: {},
        },
      ]),
      getRuntimeHealth: () => ({ connected: true, recoveryCount: 2 }),
      getNegotiatedProtocol: () => ({ era: "modern", version: "2026-07-28" }),
    };
    const manager = new McpRuntimeManager(registry, () => client);

    await manager.start({ docs: serverConfig() }, () => undefined);
    const health = await manager.refreshCatalogs("docs");

    expect(registry.get("mcp__docs__lookup")).toBeUndefined();
    expect(registry.get("mcp__docs__search")).toBeDefined();
    expect(health).toEqual([
      expect.objectContaining({
        serverName: "docs",
        status: "healthy",
        connected: true,
        registeredTools: 1,
        recoveryCount: 2,
        protocol: "2026-07-28",
      }),
    ]);
    await manager.stop();
  });

  it("reports a disconnected client as degraded immediately", async () => {
    const registry = new ToolRegistry();
    let connected = true;
    const client: McpRuntimeClient = {
      ...mockClient(),
      getRuntimeHealth: () => ({
        connected,
        recoveryCount: 0,
        ...(connected ? {} : { lastError: "server exited" }),
      }),
    };
    const manager = new McpRuntimeManager(registry, () => client);
    await manager.start({ docs: serverConfig() }, () => undefined);

    connected = false;

    expect(manager.listHealth()).toEqual([
      expect.objectContaining({
        serverName: "docs",
        status: "degraded",
        connected: false,
        lastError: "server exited",
      }),
    ]);
    await manager.stop();
  });

  it("does not send a tool while discovery keeps invalidating its own result", async () => {
    const registry = new ToolRegistry();
    const client = mockClient();
    let notify = () => {};
    client.onCatalogChanged = listener => {
      notify = () => listener(["tools"]);
      return () => {};
    };
    let changes = 0;
    client.listTools = async () => {
      if (++changes <= 2) notify();
      return [{ name: "lookup", description: "Look up a value", inputSchema: {} }];
    };
    const manager = new McpRuntimeManager(registry, () => client);
    await manager.start({ docs: serverConfig() }, () => {});
    try {
      notify();
      const invoke = () =>
        registry.get("mcp__docs__lookup")!.execute({}, { cwd: process.cwd(), sessionId: "s" });
      expect((await invoke()).failure?.code).toBe("mcp_not_sent");
      expect(client.callTool).not.toHaveBeenCalled();
      expect((await invoke()).ok).toBe(true);
      expect(client.callTool).toHaveBeenCalledOnce();
    } finally {
      await manager.stop();
    }
  });

  it("coalesces server notifications into one live catalog refresh", async () => {
    vi.useFakeTimers();
    try {
      const registry = new ToolRegistry();
      let notify: ((kinds: Array<"tools" | "resources" | "prompts">) => void) | undefined;
      const listTools = vi.fn(async () => [
        { name: "current", description: "Current tool", inputSchema: {} },
      ]);
      const client: McpRuntimeClient = {
        ...mockClient(),
        listTools,
        onCatalogChanged: (listener) => {
          notify = listener;
          return () => {
            notify = undefined;
          };
        },
      };
      const manager = new McpRuntimeManager(registry, () => client);
      await manager.start({ docs: serverConfig() }, () => undefined);

      notify?.(["tools"]);
      notify?.(["tools"]);
      await vi.advanceTimersByTimeAsync(101);

      expect(listTools).toHaveBeenCalledOnce();
      expect(registry.get("mcp__docs__lookup")).toBeUndefined();
      expect(registry.get("mcp__docs__current")).toBeDefined();
      await manager.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("registers a resource reader and captures prompts when advertised", async () => {
    let notifyPrompts = () => {};
    const registry = new ToolRegistry();
    const base = mockClient();
    const client: McpRuntimeClient = {
      ...base,
      onCatalogChanged: listener => {
        notifyPrompts = () => listener(["prompts"]);
        return () => {};
      },
      getServerCapabilities: () => ({
        tools: true,
        resources: true,
        prompts: true,
        tasks: false,
        resourceSubscriptions: false,
        resourceListChanged: false,
        toolListChanged: false,
        promptListChanged: false,
        elicitation: false,
        sampling: false,
      }),
      listResources: vi.fn(async () => [
        { uri: "docs://readme", name: "README", description: "Intro" },
      ]),
      listResourceTemplates: vi.fn(async () => [
        {
          uriTemplate: "docs://topic/{name}",
          name: "Topic",
          description: "",
        },
      ]),
      readResource: vi.fn(async () => "resource body"),
      listPrompts: vi.fn(async () => [
        {
          name: "summarize",
          description: "Summarize a document",
          arguments: [{ name: "topic", description: "", required: true }],
        },
      ]),
      getPrompt: vi.fn(async (_name, args) => `Summarize ${args?.topic ?? ""}`),
    };
    const report = vi.fn();
    const manager = new McpRuntimeManager(registry, () => client);

    const result = await manager.start({ docs: serverConfig() }, report);

    expect(result.startedServers).toBe(1);
    expect(result.registeredTools).toBe(2);
    expect(registry.get("mcp__docs__read_resource")?.risk).toBe("read");
    expect(registry.get("mcp__docs__read_resource")?.description).toContain(
      "docs://topic/{name}",
    );

    const prompts = manager.listPrompts();
    expect(prompts).toEqual([
      expect.objectContaining({
        serverName: "docs",
        prompt: expect.objectContaining({ name: "summarize" }),
      }),
    ]);
    await expect(
      manager.expandPrompt("docs", "summarize", { topic: "auth" }),
    ).resolves.toBe("Summarize auth");
    client.listPrompts = async () => [];
    notifyPrompts();
    await expect(manager.expandPrompt("docs", "summarize")).rejects.toThrow(/Unknown MCP prompt/);
    expect(client.getPrompt).toHaveBeenCalledOnce();
    await expect(manager.expandPrompt("docs", "missing")).rejects.toThrow(
      /Unknown MCP prompt/,
    );

    await manager.stop();
    expect(registry.get("mcp__docs__read_resource")).toBeUndefined();
    expect(manager.listPrompts()).toEqual([]);
  });

  it("skips resource and prompt discovery when disabled in config", async () => {
    const registry = new ToolRegistry();
    const base = mockClient();
    const listResources = vi.fn(async () => []);
    const listPrompts = vi.fn(async () => []);
    const client: McpRuntimeClient = {
      ...base,
      getServerCapabilities: () => ({
        tools: true,
        resources: true,
        prompts: true,
        tasks: false,
        resourceSubscriptions: false,
        resourceListChanged: false,
        toolListChanged: false,
        promptListChanged: false,
        elicitation: false,
        sampling: false,
      }),
      listResources,
      listPrompts,
    };
    const manager = new McpRuntimeManager(registry, () => client);

    const config = {
      ...serverConfig(),
      resources: { enabled: false },
      prompts: { enabled: false },
    };
    await manager.start({ docs: config }, () => undefined);

    expect(listResources).not.toHaveBeenCalled();
    expect(listPrompts).not.toHaveBeenCalled();
    await manager.stop();
  });

  it("rolls back a server when normalized tool names collide", async () => {
    const registry = new ToolRegistry();
    const client = mockClient({ duplicateTools: true });
    const manager = new McpRuntimeManager(registry, () => client);

    const result = await manager.start(
      { docs: serverConfig() },
      () => undefined,
    );

    expect(result.startedServers).toBe(0);
    expect(result.registeredTools).toBe(0);
    expect(result.failures[0]?.message).toContain("tool name collision");
    expect(registry.get("mcp__docs__lookup")).toBeUndefined();
    expect(client.stop).toHaveBeenCalledOnce();
  });
});
