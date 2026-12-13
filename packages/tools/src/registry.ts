import { z } from "zod";
import { CoBunTool } from "./types.js";
import { ToolExecutionContractMetadataSchema } from "./ToolContract.js";

const ToolRegistrationSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  description: z.string().trim().min(1).max(20_000),
  risk: z.enum(["read", "write", "execute", "network", "dangerous"]),
  inputSchema: z.custom<CoBunTool["inputSchema"]>(
    value =>
      typeof value === "object" && value !== null && "safeParse" in value
      && typeof value.safeParse === "function",
    "inputSchema must expose a safeParse function.",
  ),
  execute: z.custom<CoBunTool["execute"]>(
    value => typeof value === "function",
    "execute must be a function.",
  ),
  execution: ToolExecutionContractMetadataSchema.optional(),
});

export interface ToolRegistrationOptions {
  /** Replace an existing tool deliberately; duplicates fail closed by default. */
  replace?: boolean;
}

export class ToolRegistry {
  private readonly tools = new Map<string, { tool: CoBunTool; identity: symbol }>();

  /** Publish the entire contribution or leave all existing registrations intact. */
  public registerAll(tools: readonly CoBunTool[], options: ToolRegistrationOptions = {}): void {
    const pending = new Map<string, CoBunTool>();
    for (const tool of tools) {
      const { name } = ToolRegistrationSchema.parse(tool);
      if (pending.has(name) || (this.tools.has(name) && !options.replace))
        throw new Error(`Tool "${name}" is already registered.`);
      pending.set(name, tool);
    }
    for (const [name, tool] of pending)
      this.tools.set(name, { tool, identity: Symbol(name) });
  }

  /** A new registration invalidates older approvals even if it reuses the object. */
  public registration(name: string): symbol | undefined {
    return this.tools.get(name)?.identity;
  }

  public register(
    tool: CoBunTool<unknown, unknown>,
    options: ToolRegistrationOptions = {},
  ): void {
    this.registerAll([tool], options);
  }

  public unregister(
    name: string,
    expectedTool?: CoBunTool<unknown, unknown>,
  ): boolean {
    if (expectedTool && this.get(name) !== expectedTool) return false;
    return this.tools.delete(name);
  }

  get(name: string): CoBunTool<unknown, unknown> | undefined {
    return this.tools.get(name)?.tool;
  }

  list(): CoBunTool<unknown, unknown>[] {
    return Array.from(this.tools.values(), entry => entry.tool);
  }

  getDefinitions() {
    return this.list().map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      inputJsonSchema: t.inputJsonSchema,
    }));
  }
}

export const toolRegistry = new ToolRegistry();
