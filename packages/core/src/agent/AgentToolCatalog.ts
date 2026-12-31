import {
  ToolBinding,
  ToolInvocation,
  type ToolPreparation,
} from "../tool-runtime/ToolInvocation.js";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import type { CoBunConfig } from "@cobun-oven/config";
import { z } from "zod";
import {
  WriteFileInputSchema,
  isToolEnabled,
  type ToolRegistry,
  type CoBunTool,
} from "@cobun-oven/tools";

interface ToolPolicy {
  stageOutputs?: readonly string[];
  allowedTools?: readonly string[];
  disallowedTools?: readonly string[];
  finalResponseOnly: boolean;
  planningOnly?: boolean;
}

/** Planning may inspect the workspace and update only the session checklist. */
const planningTools = new Set([
  "read_file",
  "list_files",
  "glob",
  "grep",
  "search_symbols",
  "find_symbol_references",
  "git_status",
  "git_diff",
  "update_plan",
]);

/** Snapshot the tools admitted to one request and enforce the same catalog at execution. */
export class AgentToolCatalog {
  private readonly admitted;
  private readonly prepared = new WeakMap<CoBunToolCall, ToolPreparation>();
  public readonly definitions;

  constructor(
    private readonly registry: ToolRegistry,
    config: CoBunConfig,
    policy: ToolPolicy,
  ) {
    const denied = new Set(policy.disallowedTools);
    this.admitted = new Map(
      registry
        .list()
        .filter(
          (tool) =>
            !policy.finalResponseOnly
            && (!policy.stageOutputs || planningTools.has(tool.name)
              || (tool.name === "write_file" && policy.stageOutputs.length > 0))
            && (!policy.planningOnly || planningTools.has(tool.name))
            && !denied.has(tool.name) && isToolEnabled(tool.name, config)
            && (policy.allowedTools === undefined
              || policy.allowedTools.includes(tool.name)),
        )
        .map((tool) => [tool.name, new ToolBinding(tool, registry)]),
    );
    // Match the exact-path admission policy without changing the shared registry.
    const stageWriter = policy.stageOutputs?.length
      ? WriteFileInputSchema.extend({ path: z.enum([...new Set(policy.stageOutputs)]) })
      : undefined;
    this.definitions = [...this.admitted.values()]
      .map(({ tool }) => ({
        name: tool.name,
        description: policy.stageOutputs && tool.name === "write_file"
          ? tool.description + " Only these outputs are authorized in this stage: "
            + JSON.stringify(policy.stageOutputs)
          : tool.description,
        inputSchema:
          stageWriter && tool.name === "write_file" && tool.inputSchema === WriteFileInputSchema
            && !tool.inputJsonSchema
            ? stageWriter
            : tool.inputSchema,
        inputJsonSchema: tool.inputJsonSchema,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Reject calls outside this request's policy, including tools replaced during generation. */
  public rejection(name: string): string | undefined {
    const tool = this.admitted.get(name);
    if (!tool)
      return `Tool "${name}" is not enabled for this request. Select a tool from the provided catalog.`;
    if (!tool.matches(this.registry))
      return `Tool "${name}" changed after approval for this request. Request its current definition before retrying.`;
    return undefined;
  }

  /** Bind execution to the admitted implementation across later approval waits. */
  public get(name: string): CoBunTool | undefined {
    const binding = this.admitted.get(name);
    return binding?.matches(this.registry) ? binding.tool : undefined;
  }

  /** A parallel preflight may fall back to serial approval. Reuse only this exact proposal. */
  public prepare(call: CoBunToolCall): ToolPreparation {
    const tool = this.get(call.name);
    if (!tool) return { success: false, reason: this.rejection(call.name) ?? "Tool unavailable." };
    const previous = this.prepared.get(call);
    if (previous) {
      if (previous.success && !previous.invocation.matches(call, this.registry))
        return { success: false, reason: "Tool proposal changed during preflight." };
      return previous;
    }
    const result = ToolInvocation.prepare(call, tool, this.registry);
    this.prepared.set(call, result);
    return result;
  }
}
