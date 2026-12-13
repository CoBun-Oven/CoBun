import {
  MCPToolsListSchema,
  MCPResourcesListSchema,
  MCPResourceTemplatesListSchema,
  MCPResourceReadResultSchema,
  MCPPromptsListSchema,
  MCPTasksListSchema,
  MCPPromptGetResultSchema,
  type McpCatalogKind,
  type MCPToolDefinition,
  type MCPResource,
  type MCPResourceTemplate,
  type MCPPrompt,
  type MCPTaskSnapshot,
  type MCPTaskWaitOptions,
  type MCPTaskWaitResult,
  MCPTaskResultSchema,
  type MCPTaskResult,
  collectMcpPaginatedItems,
  type MCPServerCapabilities,
  flattenResourceContents,
  flattenPromptMessages,
} from "./McpContracts.js";
import { MCPTaskSchema, MCPCreateTaskResultSchema, createMcpTaskParams } from "./McpProtocol.js";
import { type McpToolDispatch, runMcpToolRequest } from "./McpToolDispatch.js";
import { z } from "zod";
export interface OperationOptions {
  skipModernResultCheck?: boolean;
  dispatch?: McpToolDispatch;
}

/** Shared catalog, subscriptions and durable tasks. Transport owns the connection and wire framing. */
export abstract class McpSessionOperations {
  abstract readonly serverName: string;
  protected abstract get sessionSignal(): AbortSignal;
  protected readonly restartPagination?: (error: unknown) => boolean;
  protected abstract sendOperation(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    options?: OperationOptions,
  ): Promise<unknown>;
  protected prepareDefinitions(tools: MCPToolDefinition[]): MCPToolDefinition[] {
    return tools;
  }
  protected serverCapabilities: MCPServerCapabilities = {
    tools: false,
    resources: false,
    prompts: false,
    tasks: false,
    resourceSubscriptions: false,
    resourceListChanged: false,
    toolListChanged: false,
    promptListChanged: false,
    elicitation: false,
    sampling: false,
  };
  protected readonly catalogListeners = new Set<
    (kinds: McpCatalogKind[]) => void
  >();
  protected readonly taskStatusListeners = new Set<
    (task: MCPTaskSnapshot) => void
  >();
  protected readonly resourceUpdateListeners = new Set<(uri: string) => void>();
  protected readonly toolDefinitions = new Map<string, MCPToolDefinition>();
  protected readonly elicitationCompleteListeners = new Set<
    (elicitationId: string) => void
  >();
  protected readonly rootsListChangedListeners = new Set<() => void>();
  public async listTools(abortSignal?: AbortSignal): Promise<MCPToolDefinition[]> {
    const tools = await collectMcpPaginatedItems({
      method: "tools/list",
      request: (params) => this.sendOperation("tools/list", params, abortSignal),
      parse: (value) => {
        const page = MCPToolsListSchema.parse(value);
        return { items: page.tools, nextCursor: page.nextCursor };
      },
      identity: (tool) => tool.name,
      restartOnError: this.restartPagination,
    });
    abortSignal?.throwIfAborted();
    const admitted = this.prepareDefinitions(tools);
    this.toolDefinitions.clear();
    for (const tool of admitted) this.toolDefinitions.set(tool.name, structuredClone(tool));
    return admitted;
  }

  public onCatalogChanged(
    listener: (kinds: McpCatalogKind[]) => void,
  ): () => void {
    this.catalogListeners.add(listener);
    return () => this.catalogListeners.delete(listener);
  }

  public async listResources(
    abortSignal?: AbortSignal,
  ): Promise<MCPResource[]> {
    if (!this.serverCapabilities.resources) return [];
    return collectMcpPaginatedItems({
      method: "resources/list",
      request: (params) => this.sendOperation("resources/list", params, abortSignal),
      parse: (value) => {
        const page = MCPResourcesListSchema.parse(value);
        return { items: page.resources, nextCursor: page.nextCursor };
      },
      identity: (resource) => resource.uri,
      restartOnError: this.restartPagination,
    });
  }

  /** Read one resource by URI and flatten its contents to text. */
  public async readResource(
    uri: string,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    const result = MCPResourceReadResultSchema.parse(
      await this.sendOperation("resources/read", { uri }, abortSignal),
    );
    return flattenResourceContents(result);
  }

  /** List URI templates, degrading only when an older server lacks the method. */
  public async listResourceTemplates(
    abortSignal?: AbortSignal,
  ): Promise<MCPResourceTemplate[]> {
    if (!this.serverCapabilities.resources) return [];
    try {
      return await collectMcpPaginatedItems({
        method: "resources/templates/list",
        request: (params) => this.sendOperation("resources/templates/list", params, abortSignal),
        parse: (value) => {
          const page = MCPResourceTemplatesListSchema.parse(value);
          return {
            items: page.resourceTemplates,
            nextCursor: page.nextCursor,
          };
        },
        identity: (template) => template.uriTemplate,
        restartOnError: this.restartPagination,
      });
    } catch (error: unknown) {
      if (isMethodNotFound(error)) return [];
      throw error;
    }
  }

  /** List prompts when the server advertises them; empty list otherwise. */
  public async listPrompts(abortSignal?: AbortSignal): Promise<MCPPrompt[]> {
    if (!this.serverCapabilities.prompts) return [];
    return collectMcpPaginatedItems({
      method: "prompts/list",
      request: (params) => this.sendOperation("prompts/list", params, abortSignal),
      parse: (value) => {
        const page = MCPPromptsListSchema.parse(value);
        return { items: page.prompts, nextCursor: page.nextCursor };
      },
      identity: (prompt) => prompt.name,
      restartOnError: this.restartPagination,
    });
  }

  /** Resolve one prompt with arguments and flatten it to prompt text. */
  public async getPrompt(
    name: string,
    args?: Record<string, string>,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    const result = MCPPromptGetResultSchema.parse(
      await this.sendOperation(
        "prompts/get",
        { name, arguments: args ?? {} },
        abortSignal,
      ),
    );
    return flattenPromptMessages(result);
  }

  /** Subscribe to updates for one MCP resource. */
  public async subscribeResource(
    uri: string,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    this.requireResourceSubscriptionCapability();
    await this.sendOperation(
      "resources/subscribe",
      { uri: validateResourceUri(uri) },
      abortSignal,
    );
  }

  /** Stop receiving updates for one MCP resource. */
  public async unsubscribeResource(
    uri: string,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    this.requireResourceSubscriptionCapability();
    await this.sendOperation(
      "resources/unsubscribe",
      { uri: validateResourceUri(uri) },
      abortSignal,
    );
  }

  /** Create a durable task-augmented MCP tool call. */
  public async callToolTask(
    originalToolName: string,
    args: Record<string, unknown>,
    options: { ttl?: number; abortSignal?: AbortSignal } = {},
  ): Promise<MCPTaskSnapshot> {
    return runMcpToolRequest(async dispatch => {
      this.requireTaskCapability();
      const support = this.toolDefinitions.get(originalToolName)?.execution?.taskSupport;
      const result = await this.sendOperation(
        "tools/call",
        createMcpTaskParams(originalToolName, args, support, options.ttl),
        options.abortSignal,
        { skipModernResultCheck: true, dispatch },
      );
      return MCPCreateTaskResultSchema.parse(result).task;
    });
  }

  /** Read one durable task state without assuming a live notification stream. */
  public async getTask(
    taskId: string,
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskSnapshot> {
    this.requireTaskCapability();
    return MCPTaskSchema.parse(
      await this.sendOperation(
        "tasks/get",
        { taskId: validateTaskId(taskId) },
        abortSignal,
        { skipModernResultCheck: true },
      ),
    );
  }

  /** List tasks through opaque cursor pagination with bounded memory. */
  public async listTasks(
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskSnapshot[]> {
    this.requireTaskCapability();
    return collectMcpPaginatedItems({
      method: "tasks/list",
      request: (params) =>
        this.sendOperation("tasks/list", params, abortSignal, {
          skipModernResultCheck: true,
        }),
      parse: (value) => {
        const page = MCPTasksListSchema.parse(value);
        return { items: page.tasks, nextCursor: page.nextCursor };
      },
      identity: (task) => task.taskId,
      restartOnError: this.restartPagination,
    });
  }

  /** Request cancellation and return the receiver's authoritative state. */
  public async cancelTask(
    taskId: string,
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskSnapshot> {
    this.requireTaskCapability();
    return MCPTaskSchema.parse(
      await this.sendOperation(
        "tasks/cancel",
        { taskId: validateTaskId(taskId) },
        abortSignal,
        { skipModernResultCheck: true },
      ),
    );
  }

  /** Retrieve the underlying tool result after a task reaches a terminal state. */
  public async getTaskResult(
    taskId: string,
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskResult> {
    this.requireTaskCapability();
    return MCPTaskResultSchema.parse(
      await this.sendOperation(
        "tasks/result",
        { taskId: validateTaskId(taskId) },
        abortSignal,
        { skipModernResultCheck: true },
      ),
    );
  }

  /** Poll a durable task with bounded backoff until terminal or input-required. */
  public async waitForTask(
    taskId: string,
    options: MCPTaskWaitOptions = {},
  ): Promise<MCPTaskWaitResult> {
    const id = validateTaskId(taskId);
    const maxWaitMs = z.number().int().positive().max(86400000).parse(options.maxWaitMs ?? 600000);
    const timeout = AbortSignal.timeout(maxWaitMs);
    const signal = AbortSignal.any([
      this.sessionSignal,
      timeout,
      ...(options.abortSignal ? [options.abortSignal] : []),
    ]);
    try {
      for (;;) {
        signal.throwIfAborted();
        const task = await this.getTask(id, signal);
        signal.throwIfAborted();
        if (task.taskId !== id) throw Error("MCP returned a different task identity.");
        if (task.status !== "working") {
          const result = await this.getTaskResult(id, signal);
          signal.throwIfAborted();
          return { task, result };
        }
        await waitForMcpTaskPoll(task.pollInterval ?? 1000, signal);
      }
    } catch (error) {
      if (timeout.aborted && timeout.reason === signal.reason)
        throw Error(`MCP task "${id}" did not finish within ${maxWaitMs}ms.`);
      throw error;
    }
  }

  public onTaskStatus(listener: (task: MCPTaskSnapshot) => void): () => void {
    this.taskStatusListeners.add(listener);
    return () => this.taskStatusListeners.delete(listener);
  }

  public onResourceUpdated(listener: (uri: string) => void): () => void {
    this.resourceUpdateListeners.add(listener);
    return () => this.resourceUpdateListeners.delete(listener);
  }

  public onElicitationComplete(
    listener: (elicitationId: string) => void,
  ): () => void {
    this.elicitationCompleteListeners.add(listener);
    return () => this.elicitationCompleteListeners.delete(listener);
  }

  public onRootsListChanged(listener: () => void): () => void {
    this.rootsListChangedListeners.add(listener);
    return () => this.rootsListChangedListeners.delete(listener);
  }

  private requireTaskCapability(): void {
    if (!this.serverCapabilities.tasks) {
      throw new Error(
        `MCP server "${this.serverName}" does not advertise durable task support.`,
      );
    }
  }

  private requireResourceSubscriptionCapability(): void {
    if (!this.serverCapabilities.resourceSubscriptions) {
      throw new Error(
        `MCP server "${this.serverName}" does not advertise resource subscriptions.`,
      );
    }
  }
}
function validateTaskId(taskId: string): string {
  const parsed = z.string().trim().min(1).max(512).safeParse(taskId);
  if (!parsed.success)
    throw new Error("MCP task id must be a non-empty string.");
  return parsed.data;
}

function validateResourceUri(uri: string): string {
  const parsed = z.string().trim().min(1).max(2_048).safeParse(uri);
  if (!parsed.success) {
    throw new Error("MCP resource URI must be a non-empty string.");
  }
  return parsed.data;
}

function waitForMcpTaskPoll(
  delayMs: number,
  abortSignal?: AbortSignal,
): Promise<void> {
  if (abortSignal?.aborted) {
    return Promise.reject(createAbortError("MCP task polling was cancelled."));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(
      () => {
        settled = true;
        abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.max(1, delayMs),
    );
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      reject(createAbortError("MCP task polling was cancelled."));
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isMethodNotFound(error: unknown): boolean {
  return error instanceof Error && /MCP error -32601\b/.test(error.message);
}

function createAbortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}
