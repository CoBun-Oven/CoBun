import { randomUUID } from "node:crypto";
import type { CoBunConfig } from "@cobun-oven/config";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import type { CheckpointManager } from "@cobun-oven/sandbox";
import {
  ApplyPatchTool,
  FileVersions,
  toolRegistry,
  type CoBunTool,
  type ToolContext,
  type ToolReadRoot,
  type ToolRegistry,
  type ToolResult,
  type ToolRuntimeServices,
} from "@cobun-oven/tools";
import { ToolInvocation } from "../tool-runtime/ToolInvocation.js";
import { rejectBeforeExecution, ToolRuntime } from "../tool-runtime/ToolRuntime.js";

/** Adapt Task calls to the runtime, binding the approved tool, Skill roots and patch checkpoints. */
export class StepRunner {
  public readonly fileVersions = new FileVersions();
  private readRoots: ToolReadRoot[] = [];
  private readonly runtime = new ToolRuntime();

  constructor(
    private readonly cwd: string,
    private readonly sessionId: string,
    private readonly config?: CoBunConfig,
    private readonly services?: ToolRuntimeServices,
    private readonly registry: ToolRegistry = toolRegistry,
    private readonly checkpoints?: CheckpointManager,
    private readonly mediaJobs?: ToolContext["mediaJobs"],
  ) {}

  public setReadRoots(roots: ToolReadRoot[]): void {
    this.readRoots = structuredClone(roots);
  }

  /** Guard workspace transitions while cancelled in-process tools still own work. */
  public assertIdle(): void {
    if (this.hasPendingExecutions())
      throw new Error(
        "A previous tool is still executing or stopping. Wait for it to settle before starting another run, changing sessions, or rolling back files.",
      );
  }

  public hasPendingExecutions(): boolean {
    return this.runtime.hasPendingExecutions();
  }
  public whenIdle(): Promise<void> {
    return this.runtime.whenIdle();
  }

  /** Direct calls validate here. Approved proposals carry their normalized input across approval waits. */
  public async run(
    call: CoBunToolCall,
    signal?: AbortSignal,
    admitted?: CoBunTool | ToolInvocation,
    beforeExecute?: () => void,
    onSettled?: (result: ToolResult, detached: boolean) => void | Promise<void>,
  ): Promise<ToolResult> {
    if (signal?.aborted)
      return rejectBeforeExecution("cancelled", "Tool execution was cancelled before it started.");
    const tool = this.registry.get(call.name);
    const expected = admitted instanceof ToolInvocation ? admitted.tool : admitted;
    if (expected && tool !== expected)
      return rejectBeforeExecution(
        "unavailable",
        `Tool "${call.name}" changed after approval. Request its current definition before retrying.`,
      );
    if (!tool)
      return rejectBeforeExecution("unavailable", `Tool "${call.name}" not found in registry.`);
    let invocation: ToolInvocation;
    if (admitted instanceof ToolInvocation) invocation = admitted;
    else {
      const parsed = ToolInvocation.prepare(call, tool, this.registry);
      if (!parsed.success) return rejectBeforeExecution("invalid_input", parsed.reason);
      invocation = parsed.invocation;
    }
    const isCurrent = () => invocation.matches(call, this.registry);
    if (!isCurrent())
      return rejectBeforeExecution("unavailable", "Tool or arguments changed after approval.");
    const { id } = call;
    const checkpoints = this.checkpoints;
    const group = checkpoints && tool instanceof ApplyPatchTool ? randomUUID() : undefined;
    return this.runtime.run(
      tool,
      invocation.input,
      {
        cwd: this.cwd,
        sessionId: this.sessionId,
        config: this.config,
        services: this.services,
        ...(tool.name === "generate_image" || tool.name === "generate_video"
          ? { mediaJobs: this.mediaJobs }
          : {}),
        fileVersions: this.fileVersions,
        abortSignal: signal,
        ...(checkpoints && group
          ? {
            checkpointPatchFile: (path, before, after) =>
              checkpoints.preparePatchFile(id, group, path, before, after),
          }
          : {}),
        ...(this.readRoots.length > 0 && tool.risk === "read"
          ? { readRoots: structuredClone(this.readRoots) }
          : {}),
      },
      { isCurrent, beforeExecute, onSettled },
    );
  }
}
