import { setTimeout as delay } from "node:timers/promises";
import {
  MCP_CATALOG_KINDS,
  McpToolDispatchError,
  type McpCatalogKind,
  type MCPToolDefinition,
  type MCPToolClient,
} from "@cobun-oven/mcp";
import { runCleanupSteps } from "@cobun-oven/shared";
import type { ToolRegistry } from "@cobun-oven/tools";
import { ServerCatalog } from "./ServerCatalog.js";
import {
  safeMcpRuntimeMessage,
  type McpRuntimeClient,
  type McpServers,
  type McpServerHealth,
} from "./RuntimeContracts.js";

/** Cancelling one waiter must never cancel the shared server reconnect. */
async function waitForServer(work: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

/** One connection owns its catalog, refresh queue, health and bounded recovery window. */
export class ServerSession {
  readonly catalog: ServerCatalog;
  private readonly lifetime = new AbortController();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly attempts: number[] = [];
  private readonly pending = new Set<McpCatalogKind>();
  private timer?: NodeJS.Timeout;
  private updating?: Promise<void>;
  private reconnecting?: Promise<MCPToolDefinition[]>;
  private needsSnapshot = false;
  private status: McpServerHealth["status"] = "healthy";
  private lastError?: string;
  private lastRefreshAt?: string;

  constructor(
    private readonly name: string,
    private readonly config: McpServers[string],
    readonly client: McpRuntimeClient,
    registry: ToolRegistry,
    private readonly report: (message: string) => void,
  ) {
    this.catalog = new ServerCatalog(registry, name, config, client, check => this.bind(check));
  }

  async publish(tools: MCPToolDefinition[]): Promise<void> {
    const client = this.client;
    const listen = (remove?: () => void) => {
      if (remove) this.unsubscribers.push(remove);
    };
    listen(client.onCatalogChanged?.(kinds => this.schedule(kinds)));
    listen(
      client.onElicitationComplete?.(id => {
        if (!this.lifetime.signal.aborted)
          this.report(
            `  ● MCP server "${this.name}" completed URL elicitation "${id}"; retry the paused operation when ready.`,
          );
      }),
    );
    listen(
      client.onRootsListChanged?.(() => {
        if (!this.lifetime.signal.aborted)
          this.report(
            `  ● MCP server "${this.name}" requested a roots refresh; CoBun will re-evaluate the permitted workspace root on the next interaction.`,
          );
      }),
    );
    await this.catalog.refresh(MCP_CATALOG_KINDS, this.lifetime.signal, tools);
    this.lastRefreshAt = new Date().toISOString();
    this.catalog.reportTools(this.report);
    if (this.pending.size) this.schedule([]);
  }

  health(): McpServerHealth {
    const state = this.client.getRuntimeHealth?.();
    const protocol = this.client.getNegotiatedProtocol?.()?.version;
    const lastError = this.lastError ?? state?.lastError;
    return {
      serverName: this.name,
      connected: state?.connected ?? true,
      status: state?.connected === false ? "degraded" : this.status,
      registeredTools: this.catalog.size,
      recoveryCount: state?.recoveryCount ?? 0,
      ...(protocol ? { protocol } : {}),
      lastRefreshAt: this.lastRefreshAt,
      ...(lastError ? { lastError: safeMcpRuntimeMessage(lastError) } : {}),
    };
  }

  async expandPrompt(name: string, args?: Record<string, string>): Promise<string> {
    const signal = this.lifetime.signal;
    await this.ready(signal, "prompts");
    this.assertCurrent("prompts");
    if (!this.catalog.hasPrompt(name) || !this.client.getPrompt)
      throw Error(`Unknown MCP prompt "${name}" on server "${this.name}".`);
    const text = await this.client.getPrompt(name, args, signal);
    signal.throwIfAborted();
    return text;
  }

  private bind(check: () => void): MCPToolClient {
    const run = async <T>(
      signal: AbortSignal | undefined,
      kind: McpCatalogKind,
      invoke: (s: AbortSignal) => Promise<T>,
    ): Promise<T> => {
      const active = signal
        ? AbortSignal.any([signal, this.lifetime.signal])
        : this.lifetime.signal;
      try {
        await this.ready(active, kind);
        this.assertCurrent(kind);
        active.throwIfAborted();
        check();
      } catch (error) {
        throw new McpToolDispatchError("not_sent", error);
      }
      try {
        return await invoke(active);
      } catch (error) {
        if (!this.lifetime.signal.aborted && this.client.getRuntimeHealth?.().connected === false) {
          this.status = "degraded";
          this.lastError = safeMcpRuntimeMessage(error);
          if (
            this.config.transport === "stdio" && this.config.recovery?.enabled !== false
            && !this.updating
          )
            void this.refresh();
        }
        // Dispatch may already have committed effects. Never replay it on recovery.
        throw error;
      }
    };
    return {
      callTool: (name, args, signal, options) =>
        run(signal, "tools", s => this.client.callTool(name, args, s, options)),
      readResource: (uri, signal) =>
        run(signal, "resources", s =>
          this.client.readResource?.(uri, s)
            ?? Promise.reject(Error("MCP resource support is unavailable."))),
    };
  }

  /** A notification may have arrived during the last bounded discovery pass. */
  private assertCurrent(kind: McpCatalogKind): void {
    if (
      this.updating || this.pending.has(kind) || this.needsSnapshot
      || this.client.getRuntimeHealth?.().connected === false
    )
      throw Error(this.lastError ?? "MCP catalog is still changing. Refresh before dispatch.");
  }

  private async ready(signal: AbortSignal, kind: McpCatalogKind): Promise<void> {
    signal.throwIfAborted();
    if (
      this.updating || this.needsSnapshot || this.client.getRuntimeHealth?.().connected === false
      || this.pending.has(kind)
    )
      await waitForServer(
        this.updating ?? this.refresh(this.pending.size ? [] : MCP_CATALOG_KINDS),
        signal,
      );
    signal.throwIfAborted();
    if (this.needsSnapshot || this.client.getRuntimeHealth?.().connected === false)
      throw Error(this.lastError ?? "MCP server is disconnected.");
  }

  private schedule(kinds: McpCatalogKind[]): void {
    if (this.lifetime.signal.aborted) return;
    for (const kind of kinds) this.pending.add(kind);
    if (!this.lastRefreshAt || this.timer || this.updating) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh([]);
    }, 100);
    this.timer.unref?.();
  }

  /** Coalesce bursts while retaining a trailing refresh for changes during discovery. */
  refresh(kinds: readonly McpCatalogKind[] = MCP_CATALOG_KINDS): Promise<void> {
    if (this.lifetime.signal.aborted) return Promise.resolve();
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const kind of kinds) this.pending.add(kind);
    if (!this.updating) {
      this.updating = Promise.resolve().then(async () => {
        try {
          // A server may announce a change on every list response. Bound each drain.
          for (
            let pass = 0;
            pass < 2 && this.pending.size && !this.lifetime.signal.aborted;
            pass++
          ) {
            const next = [...this.pending];
            this.pending.clear();
            await this.refreshOnce(next);
          }
        } finally {
          this.updating = undefined;
          if (this.pending.size) this.schedule([]);
        }
      });
    }
    return this.updating;
  }

  private async refreshOnce(kinds: McpCatalogKind[]): Promise<void> {
    const signal = this.lifetime.signal;
    this.status = "refreshing";
    try {
      let definitions: MCPToolDefinition[] | undefined;
      if (this.client.getRuntimeHealth?.().connected === false) {
        this.needsSnapshot = true;
        definitions = await this.reconnect();
      }
      signal.throwIfAborted();
      await this.catalog.refresh(
        this.needsSnapshot ? MCP_CATALOG_KINDS : kinds,
        signal,
        definitions,
      );
      signal.throwIfAborted();
      this.needsSnapshot = false;
      this.status = "healthy";
      this.lastError = undefined;
      this.lastRefreshAt = new Date().toISOString();
      this.report(
        definitions
          ? `  ✔ Recovered MCP server "${this.name}".`
          : `  ✔ Refreshed MCP catalog for "${this.name}" (${kinds.join(", ")})`,
      );
    } catch (error) {
      if (signal.aborted) return;
      // The wire client may already have received a different tool schema.
      this.needsSnapshot = true;
      this.lastError = safeMcpRuntimeMessage(error);
      this.status = "degraded";
      this.report(`  ⚠️ MCP catalog refresh failed for "${this.name}": ${this.lastError}`);
    }
  }

  private async reconnect(): Promise<MCPToolDefinition[]> {
    const recovery = this.config.recovery
      ?? {
        enabled: true,
        maxAttempts: 3,
        windowMs: 60000,
        initialBackoffMs: 250,
        maxBackoffMs: 4000,
      };
    if (this.config.transport !== "stdio" || !recovery.enabled || !this.client.reconnect)
      throw Error(`Automatic MCP recovery is unavailable for "${this.name}".`);
    const now = Date.now();
    while (this.attempts.length && now - this.attempts[0] >= recovery.windowMs)
      this.attempts.shift();
    const attempt = this.attempts.length;
    if (attempt >= recovery.maxAttempts)
      throw Error(`MCP server "${this.name}" exceeded its automatic recovery budget.`);
    await delay(
      Math.min(recovery.maxBackoffMs, recovery.initialBackoffMs * 2 ** attempt),
      undefined,
      { signal: this.lifetime.signal },
    );
    this.lifetime.signal.throwIfAborted();
    this.attempts.push(Date.now());
    this.report(
      `  ● Recovering MCP server "${this.name}" (attempt ${
        attempt + 1
      }/${recovery.maxAttempts})...`,
    );
    this.reconnecting = this.client.reconnect();
    try {
      return await this.reconnecting;
    } finally {
      this.reconnecting = undefined;
    }
  }

  /** Invalidate callbacks synchronously. Only a reconnect can create a new process during teardown. */
  async retire(): Promise<void> {
    this.lifetime.abort();
    clearTimeout(this.timer);
    this.pending.clear();
    this.catalog.clear();
    await runCleanupSteps(...this.unsubscribers.splice(0), async () => {
      await this.reconnecting?.catch(() => undefined);
    });
  }
}
