import { isDeepStrictEqual } from "node:util";
import {
  DynamicMCPTool,
  McpResourceTool,
  createMcpToolName,
  type MCPToolClient,
  type MCPToolDefinition,
  type MCPResource,
  type MCPResourceTemplate,
  type MCPPrompt,
  type McpCatalogKind,
} from "@cobun-oven/mcp";
import type { CoBunTool, ToolRegistry } from "@cobun-oven/tools";
import type { McpServers, McpRuntimeClient } from "./RuntimeContracts.js";

interface Entry {
  tool: CoBunTool;
  definition: unknown;
  identity?: symbol;
}
interface Resources {
  resources: MCPResource[];
  templates: MCPResourceTemplate[];
}

/** Own one server's complete snapshot. No registry mutations occur during asynchronous discovery. */
export class ServerCatalog {
  private entries = new Map<string, Entry>();
  private definitions: MCPToolDefinition[] = [];
  private resources?: Resources;
  private prompts: MCPPrompt[] = [];
  constructor(
    private readonly registry: ToolRegistry,
    private readonly name: string,
    private readonly config: McpServers[string],
    private readonly client: McpRuntimeClient,
    private readonly bind: (assertCurrent: () => void) => MCPToolClient,
  ) {}

  get size(): number {
    return this.entries.size;
  }
  listPrompts(): MCPPrompt[] {
    return structuredClone(this.prompts);
  }
  hasPrompt(name: string): boolean {
    return this.prompts.some(p => p.name === name);
  }

  /** Replace the requested collections as a single validated unit, preserving unchanged bindings. */
  async refresh(
    kinds: readonly McpCatalogKind[],
    signal: AbortSignal,
    initial?: MCPToolDefinition[],
  ): Promise<void> {
    signal.throwIfAborted();
    const caps = this.client.getServerCapabilities?.();
    const tools = initial ?? (kinds.includes("tools") && this.client.listTools
      ? caps?.tools === false ? [] : await this.client.listTools(signal)
      : this.definitions);
    signal.throwIfAborted();
    let resources = this.resources;
    if (kinds.includes("resources")) {
      resources = undefined;
      if (
        this.config.resources?.enabled !== false && caps?.resources && this.client.listResources
      ) {
        const [items, templates] = await Promise.all([
          this.client.listResources(signal),
          this.client.listResourceTemplates?.(signal) ?? [],
        ]);
        resources = { resources: items, templates };
      }
    }
    signal.throwIfAborted();
    let prompts = this.prompts;
    if (kinds.includes("prompts")) {
      prompts = this.config.prompts?.enabled !== false && caps?.prompts && this.client.listPrompts
        ? await this.client.listPrompts(signal)
        : [];
    }
    signal.throwIfAborted();
    this.publish(structuredClone(tools), structuredClone(resources), structuredClone(prompts));
  }

  private owns(name: string, entry: Entry): boolean {
    return this.registry.get(name) === entry.tool
      && this.registry.registration(name) === entry.identity;
  }

  private publish(
    definitions: MCPToolDefinition[],
    resources: Resources | undefined,
    prompts: MCPPrompt[],
  ): void {
    const next = new Map<string, Entry>();
    const stage = (
      remote: string,
      definition: unknown,
      create: (client: MCPToolClient) => CoBunTool,
    ) => {
      const name = createMcpToolName(this.name, remote);
      const previous = this.entries.get(name);
      if (next.has(name) || (this.registry.get(name) && (!previous || !this.owns(name, previous))))
        throw Error(
          `MCP tool name collision after normalization: "${name}". Rename the server or remote tool.`,
        );
      if (
        previous && this.owns(name, previous) && isDeepStrictEqual(previous.definition, definition)
      ) {
        next.set(name, previous);
        return;
      }
      const bound = this.bind(() => {
        if (this.entries.get(name) !== entry || !this.owns(name, entry))
          throw Error(
            `MCP tool "${name}" changed after discovery. Request the current definition.`,
          );
      });
      const entry: Entry = { definition, tool: create(bound) };
      next.set(name, entry);
    };
    for (const definition of definitions) {
      const risk = this.config.tools?.[definition.name]?.risk ?? "execute";
      stage(
        definition.name,
        definition,
        client => new DynamicMCPTool(this.name, structuredClone(definition), risk, client),
      );
    }
    if (resources)
      stage(
        "read_resource",
        { reader: resources },
        client => new McpResourceTool(this.name, resources.resources, client, resources.templates),
      );
    // registerAll validates every replacement before modifying any registration.
    const changed = [...next.values()].filter(entry => !entry.identity);
    this.registry.registerAll(changed.map(entry => entry.tool), { replace: true });
    for (const entry of changed) entry.identity = this.registry.registration(entry.tool.name);
    for (const [name, entry] of this.entries)
      if (!next.has(name) && this.owns(name, entry)) this.registry.unregister(name, entry.tool);
    this.entries = next;
    this.definitions = definitions;
    this.resources = resources;
    this.prompts = prompts;
  }

  reportTools(report: (message: string) => void): void {
    for (const { tool } of this.entries.values())
      report(`  ✔ Registered MCP tool: ${tool.name} (${tool.risk})`);
  }
  /** Retire only registrations belonging to this exact server generation. */
  clear(): void {
    for (const [name, entry] of this.entries)
      if (this.owns(name, entry)) this.registry.unregister(name, entry.tool);
    this.entries.clear();
    this.prompts = [];
    this.definitions = [];
    this.resources = undefined;
  }
}
