import type { CoBunToolCall } from "@cobun-oven/model-providers";
import type { CoBunTool, ToolRegistry } from "@cobun-oven/tools";
import { redactSecrets } from "@cobun-oven/shared";
import type { z } from "zod";

export type ToolPreparation =
  | { success: false; reason: string; validationError?: z.ZodError }
  | PreparedTool;

export interface PreparedTool {
  success: true;
  invocation: ToolInvocation;
  raw: unknown;
}

function detail(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500);
}

/** Capture the executable parts of a tool before exposing its definition to a model. */
export class ToolBinding {
  private readonly definition;

  constructor(public readonly tool: CoBunTool, private readonly registry?: ToolRegistry) {
    this.definition = {
      name: tool.name,
      identity: registry?.registration(tool.name),
      execute: tool.execute,
      recoveryIdentity: tool.recoveryIdentity,
      schema: tool.inputSchema,
      risk: tool.risk,
      execution: tool.execution,
      contract: { ...tool.execution },
    };
  }

  public matches(registry?: Pick<ToolRegistry, "get">): boolean {
    const { tool, definition } = this;
    const contract = tool.execution;
    return tool.name === definition.name && (!registry || registry.get(definition.name) === tool)
      && (!this.registry || this.registry.registration(definition.name) === definition.identity)
      && tool.recoveryIdentity === definition.recoveryIdentity
      && tool.execute === definition.execute
      && tool.inputSchema === definition.schema && tool.risk === definition.risk
      && contract === definition.execution
      && contract?.version === definition.contract.version
      && contract?.readOnly === definition.contract.readOnly
      && contract?.concurrency === definition.contract.concurrency
      && contract?.idempotent === definition.contract.idempotent
      && contract?.cancellation === definition.contract.cancellation
      && contract?.timeoutMs === definition.contract.timeoutMs
      && contract?.outputSchema === definition.contract.outputSchema;
  }
}

/** Bind the normalized input to the exact proposal and implementation seen at admission. */
export class ToolInvocation {
  private readonly proposal;

  private constructor(
    call: CoBunToolCall,
    public readonly binding: ToolBinding,
    private readonly normalized: unknown,
  ) {
    this.proposal = { id: call.id, name: call.name, arguments: call.arguments };
  }

  public get tool(): CoBunTool {
    return this.binding.tool;
  }

  /** Isolate policy, event observers and the executor from each other's changes. */
  public get input(): unknown {
    return structuredClone(this.normalized);
  }

  /** A proposal edit creates a new invocation and must pass admission again. */
  public static prepare(
    call: CoBunToolCall,
    tool: CoBunTool,
    registry?: ToolRegistry,
  ): ToolPreparation {
    return ToolInvocation.parse(call, new ToolBinding(tool, registry));
  }

  /** Editing arguments cannot grant permission to a replacement implementation. */
  public edit(call: CoBunToolCall): ToolPreparation {
    if (!this.binding.matches()) return { success: false, reason: "Tool changed during approval." };
    return ToolInvocation.parse(call, this.binding);
  }

  private static parse(call: CoBunToolCall, binding: ToolBinding): ToolPreparation {
    let raw: unknown;
    try {
      raw = JSON.parse(call.arguments);
    } catch (error) {
      return { success: false, reason: "Tool input JSON parse failed: " + detail(error) };
    }
    try {
      const parsed = binding.tool.inputSchema.safeParse(raw);
      if (!parsed.success)
        return {
          success: false,
          reason: "Tool input validation failed: " + detail(parsed.error),
          validationError: parsed.error,
        };
      return {
        success: true,
        invocation: new ToolInvocation(call, binding, structuredClone(parsed.data)),
        raw,
      };
    } catch (error) {
      return { success: false, reason: "Tool input validation failed: " + detail(error) };
    }
  }

  /** Also check after asynchronous workspace admission and the final checkpoint guard. */
  public matches(call: CoBunToolCall, registry?: Pick<ToolRegistry, "get">): boolean {
    const { proposal } = this;
    return call.name === proposal.name && call.id === proposal.id
      && call.arguments === proposal.arguments
      && call.name === this.tool.name && this.binding.matches(registry);
  }
}
