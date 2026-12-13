import type { CoBunConfig } from "@cobun-oven/config";
import type {
  MCPToolClient,
  MCPClient,
  MCPInteractionHandlers,
  MCPToolDefinition,
  MCPPrompt,
} from "@cobun-oven/mcp";
import { redactAuditText } from "@cobun-oven/session";
import { sanitizeExternalErrorMessage } from "@cobun-oven/shared";
export type McpServers = CoBunConfig["mcpServers"];

export interface McpRuntimeClient extends MCPToolClient {
  start(): Promise<MCPToolDefinition[]>;
  stop(): ReturnType<MCPClient["stop"]>;
}

export type McpRuntimeClientFactory = (
  serverName: string,
  serverConfig: McpServers[string],
  interactions?: MCPInteractionHandlers,
) => McpRuntimeClient;

export interface McpRuntimeManagerOptions {
  interactions?: MCPInteractionHandlers;
}

export interface McpRuntimeStartResult {
  startedServers: number;
  registeredTools: number;
  failures: Array<{ serverName: string; message: string }>;
}

export interface McpPromptDescriptor {
  serverName: string;
  prompt: MCPPrompt;
}

export interface McpServerHealth {
  serverName: string;
  status: "healthy" | "refreshing" | "degraded" | "failed";
  connected: boolean;
  registeredTools: number;
  retryable?: boolean;
  recoveryCount: number;
  protocol?: string;
  lastRefreshAt?: string;
  lastError?: string;
}

/** Sanitize transport-supplied diagnostics before storing health snapshots or displaying them. */
export function safeMcpRuntimeMessage(error: unknown): string {
  return redactAuditText(sanitizeExternalErrorMessage(error, { singleLine: true }))
    || "Unknown MCP startup failure.";
}
