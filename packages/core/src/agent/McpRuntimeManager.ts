import {
  MCPClient,
  StreamableHttpMCPClient,
  createMcpTokenStore,
  type MCPInteractionHandlers,
} from "@cobun-oven/mcp";
import type { ToolRegistry } from "@cobun-oven/tools";
import { runCleanupSteps } from "@cobun-oven/shared";
import { ServerSession } from "./mcp/ServerSession.js";
import {
  safeMcpRuntimeMessage,
  type McpServers,
  type McpRuntimeClient,
  type McpRuntimeClientFactory,
  type McpRuntimeManagerOptions,
  type McpRuntimeStartResult,
  type McpPromptDescriptor,
  type McpServerHealth,
} from "./mcp/RuntimeContracts.js";
export type {
  McpRuntimeClient,
  McpRuntimeClientFactory,
  McpRuntimeManagerOptions,
  McpRuntimeStartResult,
  McpPromptDescriptor,
  McpServerHealth,
} from "./mcp/RuntimeContracts.js";

/** Serialize connection lifecycles while independent servers discover and recover in parallel. */
export class McpRuntimeManager {
  private readonly clients = new Set<McpRuntimeClient>();
  private lifecycle = Promise.resolve();
  private readonly sessions = new Map<string, ServerSession>();
  private readonly failures = new Map<string, McpServerHealth>();
  private readonly retries = new Map<string, () => Promise<McpRuntimeStartResult>>();
  private readonly createClient: McpRuntimeClientFactory;

  public constructor(
    private readonly registry: ToolRegistry,
    createClient?: McpRuntimeClientFactory,
    private readonly options: McpRuntimeManagerOptions = {},
  ) {
    this.createClient = createClient
      ?? ((serverName, serverConfig, interactions) => {
        if (serverConfig.transport === "streamable-http") {
          if (!serverConfig.url) {
            throw new Error(
              `MCP server "${serverName}" requires a URL for streamable-http transport.`,
            );
          }
          return new StreamableHttpMCPClient(serverName, serverConfig.url, {
            headers: serverConfig.headers,
            bearerTokenEnv: serverConfig.bearerTokenEnv,
            oauth: serverConfig.oauth,
            tokenStore: serverConfig.oauth?.mode === "authorization_code"
              ? createMcpTokenStore(serverName)
              : undefined,
            requestTimeoutMs: serverConfig.requestTimeoutMs,
            interactions,
          });
        }
        if (!serverConfig.command) {
          throw new Error(
            `MCP server "${serverName}" requires a command for stdio transport.`,
          );
        }
        return new MCPClient(
          serverName,
          serverConfig.command,
          serverConfig.args ?? [],
          serverConfig.env ?? {},
          serverConfig.inheritEnv ?? [],
          undefined,
          serverConfig.requestTimeoutMs,
          interactions,
        );
      });
  }

  private interactionHandlersFor(
    serverName: string,
    serverConfig: McpServers[string],
  ): MCPInteractionHandlers | undefined {
    const handlers = this.options.interactions;
    if (!handlers) return undefined;
    const policy = serverConfig.interactions ?? {
      elicitation: true,
      sampling: true,
      roots: true,
    };
    return {
      ...(handlers.onElicitation && policy.elicitation
        ? {
          onElicitation: (request, signal) =>
            handlers.onElicitation!({ ...request, serverName }, signal),
        }
        : {}),
      ...(handlers.onSampling && policy.sampling
        ? {
          onSampling: (request, signal) => handlers.onSampling!({ ...request, serverName }, signal),
        }
        : {}),
      ...(handlers.onRootsList && policy.roots
        ? {
          onRootsList: (request, signal) =>
            handlers.onRootsList!({ ...request, serverName }, signal),
        }
        : {}),
    };
  }

  private transition<T>(change: () => Promise<T>): Promise<T> {
    const next = this.lifecycle.then(change);
    this.lifecycle = next.then(() => undefined, () => undefined);
    return next;
  }

  public start(
    servers: McpServers,
    report: (message: string) => void,
  ): Promise<McpRuntimeStartResult> {
    const snapshot = structuredClone(servers);
    return this.transition(async () => {
      await this.stopServers();
      return this.connectServers(snapshot, message => {
        try {
          report(message);
        } catch { // A detached status view cannot own a child process.
        }
      });
    });
  }

  private async connectServers(
    servers: McpServers,
    report: (message: string) => void,
  ): Promise<McpRuntimeStartResult> {
    const result: McpRuntimeStartResult = {
      startedServers: 0,
      registeredTools: 0,
      failures: [],
    };

    const connected = await Promise.all(
      Object.entries(servers).map(async ([name, config]) => {
        let client: McpRuntimeClient | undefined;
        try {
          client = this.createClient(name, config, this.interactionHandlersFor(name, config));
          this.clients.add(client);
          const tools = await client.start();
          return { ok: true as const, name, client, tools, config };
        } catch (error) {
          return { ok: false as const, name, client, error };
        }
      }),
    );
    for (const entry of connected) {
      const serverName = entry.name;
      this.retries.delete(serverName);
      let session: ServerSession | undefined;
      try {
        if (!entry.ok) throw entry.error;
        const { client, config, tools } = entry;
        const protocol = client.getNegotiatedProtocol?.();
        if (protocol)
          report(`  ● MCP server "${serverName}" negotiated ${protocol.version} (${protocol.era})`);
        for (const warning of client.getProtocolWarnings?.() ?? []) report(`  ⚠️ ${warning}`);
        session = new ServerSession(serverName, config, client, this.registry, report);
        await session.publish(tools);
        this.failures.delete(serverName);
        this.sessions.set(serverName, session);
        result.startedServers++;
        result.registeredTools += session.catalog.size;
      } catch (error) {
        try {
          await runCleanupSteps(
            () => session?.retire(),
            () => entry.client && this.closeClient(entry.client),
          );
          const snapshot = { [serverName]: servers[serverName] };
          this.retries.set(serverName, () => this.connectServers(snapshot, report));
        } catch (closeError) {
          report(
            "  ⚠️ MCP shutdown pending for " + serverName + ": "
              + safeMcpRuntimeMessage(closeError),
          );
        }
        const message = safeMcpRuntimeMessage(error);
        this.failures.set(serverName, {
          serverName,
          status: "failed",
          retryable: this.retries.has(serverName),
          connected: false,
          registeredTools: 0,
          recoveryCount: 0,
          lastError: message,
        });
        result.failures.push({ serverName, message });
        report(`  ✖ Failed to start MCP server "${serverName}": ${message}`);
      }
    }
    return result;
  }

  public listPrompts(): McpPromptDescriptor[] {
    return Array.from(
      this.sessions,
      ([serverName, session]) =>
        session.catalog.listPrompts().map(prompt => ({ serverName, prompt })),
    ).flat();
  }

  public listHealth(): McpServerHealth[] {
    return [
      ...Array.from(this.sessions.values(), session => session.health()),
      ...Array.from(this.failures.values(), failure => ({ ...failure })),
    ]
      .sort((a, b) => a.serverName.localeCompare(b.serverName));
  }

  public async refreshCatalogs(serverName?: string): Promise<McpServerHealth[]> {
    // Only an explicit refresh can retry startup. Discard queued requests for a retired attempt.
    const retry = serverName && this.retries.get(serverName);
    if (serverName && retry) {
      await this.transition(async () => {
        if (this.retries.get(serverName) === retry) await retry();
      });
      return this.listHealth();
    }
    await Promise.all(
      Array.from(
        this.sessions,
        ([name, session]) => !serverName || serverName === name ? session.refresh() : undefined,
      ),
    );
    return this.listHealth();
  }

  public async expandPrompt(
    serverName: string,
    promptName: string,
    args?: Record<string, string>,
  ): Promise<string> {
    const session = this.sessions.get(serverName);
    if (!session)
      throw Error(`Unknown MCP prompt "${promptName}" on server "${serverName}".`);
    return session.expandPrompt(promptName, args);
  }

  public stop(): Promise<void> {
    return this.transition(() => this.stopServers());
  }

  private async closeClient(client: McpRuntimeClient): Promise<void> {
    await client.stop();
    this.clients.delete(client);
  }

  private async stopServers(): Promise<void> {
    const retiring = Array.from(this.sessions.values(), session => session.retire());
    this.sessions.clear();
    this.failures.clear();
    this.retries.clear();
    await runCleanupSteps(
      async () => {
        const results = await Promise.allSettled(retiring);
        const errors = results.flatMap(r => r.status === "rejected" ? [r.reason] : []);
        if (errors.length) throw new AggregateError(errors, "MCP catalog cleanup failed.");
      },
      async () => {
        const results = await Promise.allSettled(
          Array.from(this.clients, client => this.closeClient(client)),
        );
        const failures = results.flatMap(result =>
          result.status === "rejected" ? [result.reason] : []
        );
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1)
          throw new AggregateError(failures, "Multiple MCP clients failed to stop.");
      },
    );
  }
}
