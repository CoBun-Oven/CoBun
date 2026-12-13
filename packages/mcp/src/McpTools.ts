import {
  type MCPToolDefinition,
  type MCPResource,
  type MCPResourceTemplate,
  flattenToolContents,
  type MCPToolClient,
} from "./McpContracts.js";
import { mcpToolFailure } from "./McpToolDispatch.js";
import { sanitizeExternalErrorMessage, type ToolRisk } from "@cobun-oven/shared";
import { z } from "zod";
import { createHash } from "crypto";
import { type CoBunTool, type ToolContext, type ToolResult } from "@cobun-oven/tools";
import { createMcpInputSchema, createMcpOutputValidator } from "./JsonSchemaInput.js";
/** Adapt one remote MCP tool to CoBun's validated local tool contract. */
export class DynamicMCPTool implements
  CoBunTool<
    Record<string, unknown>,
    string
  >
{
  public readonly name: string;
  public readonly description: string;
  public readonly inputSchema: z.ZodType<Record<string, unknown>>;
  public readonly inputJsonSchema: Record<string, unknown>;
  public readonly risk: ToolRisk;
  private readonly originalToolName: string;
  private readonly outputValidator?: (value: unknown) => void;

  public constructor(
    serverName: string,
    toolDefinition: MCPToolDefinition,
    risk: ToolRisk,
    private readonly client: MCPToolClient,
  ) {
    this.name = createMcpToolName(serverName, toolDefinition.name);
    this.description = `[MCP Tool: ${serverName}] ${toolDefinition.description}`;
    this.risk = risk;
    this.originalToolName = toolDefinition.name;
    this.inputJsonSchema = toolDefinition.inputSchema;
    this.inputSchema = createMcpInputSchema(
      toolDefinition.inputSchema,
      this.name,
    );
    this.outputValidator = toolDefinition.outputSchema
      ? createMcpOutputValidator(toolDefinition.outputSchema, this.name)
      : undefined;
  }

  public async execute(
    input: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult<string>> {
    let received = false;
    try {
      const response = await this.client.callTool(
        this.originalToolName,
        input,
        context.abortSignal,
        { readOnly: this.risk === "read" },
      );
      received = true;
      const text = flattenToolContents(response);
      if (response.isError) {
        return {
          ok: false,
          error: text || "Unknown MCP tool execution error.",
        };
      }
      if (this.outputValidator) {
        if (response.structuredContent === undefined) {
          throw Error("The server omitted structured content required by its output schema.");
        }
        this.outputValidator(response.structuredContent);
      }
      return { ok: true, data: text, display: text };
    } catch (error: unknown) {
      return mcpToolFailure(error, this.risk, received);
    }
  }
}

const MCP_RESOURCE_LIST_LIMIT = 25;
const MCP_RESOURCE_DESCRIPTION_LIMIT = 4_000;

/** One read-only tool per server exposing `resources/read` to the model. */
export class McpResourceTool implements
  CoBunTool<
    Record<string, unknown>,
    string
  >
{
  public readonly name: string;
  public readonly description: string;
  public readonly inputSchema = z.object({
    uri: z.string().trim().min(1).max(2_048),
  });
  public readonly inputJsonSchema: Record<string, unknown> = {
    type: "object",
    properties: {
      uri: {
        type: "string",
        description: "URI of the MCP resource to read.",
      },
    },
    required: ["uri"],
  };
  public readonly risk: ToolRisk = "read";

  public constructor(
    serverName: string,
    resources: MCPResource[],
    private readonly client: MCPToolClient,
    resourceTemplates: MCPResourceTemplate[] = [],
  ) {
    this.name = createMcpToolName(serverName, "read_resource");
    const catalog = resources
      .slice(0, MCP_RESOURCE_LIST_LIMIT)
      .map((resource) => {
        const label = resource.name ? ` (${resource.name})` : "";
        const detail = resource.description ? `: ${resource.description}` : "";
        return `- ${resource.uri}${label}${detail}`;
      })
      .join("\n")
      .slice(0, MCP_RESOURCE_DESCRIPTION_LIMIT);
    const overflow = resources.length > MCP_RESOURCE_LIST_LIMIT
      ? `\n… and ${resources.length - MCP_RESOURCE_LIST_LIMIT} more resources.`
      : "";
    const templateCatalog = resourceTemplates
      .slice(0, MCP_RESOURCE_LIST_LIMIT)
      .map((template) => {
        const label = template.name ? ` (${template.name})` : "";
        return `- ${template.uriTemplate}${label}`;
      })
      .join("\n")
      .slice(0, MCP_RESOURCE_DESCRIPTION_LIMIT);
    this.description = `[MCP Resources: ${serverName}] Read a resource this server exposes `
      + `by URI.`
      + (catalog ? `\nKnown resources:\n${catalog}${overflow}` : "")
      + (templateCatalog ? `\nKnown URI templates:\n${templateCatalog}` : "");
  }

  public async execute(
    input: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult<string>> {
    const uri = typeof input.uri === "string" ? input.uri.trim() : "";
    if (!uri) {
      return { ok: false, error: "A non-empty resource `uri` is required." };
    }
    if (!this.client.readResource) {
      return { ok: false, error: "This MCP server has no resource support." };
    }
    try {
      const text = await this.client.readResource(uri, context.abortSignal);
      return { ok: true, data: text, display: text };
    } catch (error: unknown) {
      return {
        ok: false,
        error: `MCP resource read failed: ${safeMessage(error)}`,
      };
    }
  }
}

/** Build an OpenAI/DeepSeek-compatible function name without losing identity. */
export function createMcpToolName(
  serverName: string,
  originalToolName: string,
): string {
  const rawName = `mcp__${serverName}__${originalToolName}`;
  if (/^[A-Za-z0-9_-]{1,64}$/.test(rawName)) return rawName;

  const normalized = rawName
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|(?<!_)_+$/g, "");
  const digest = createHash("sha256").update(rawName).digest("hex").slice(0, 8);
  const prefix = (normalized || "mcp_tool").slice(0, 55).replace(/_+$/g, "");
  return `${prefix}_${digest}`;
}

function safeMessage(error: unknown): string {
  return sanitizeExternalErrorMessage(error, { singleLine: true });
}
