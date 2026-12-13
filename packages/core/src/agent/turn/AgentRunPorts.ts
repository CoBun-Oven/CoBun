import type { ToolInvocation } from "../../tool-runtime/ToolInvocation.js";
import type { VerificationSnapshot } from "../../verification/VerificationWorkspace.js";
import type { RunVerificationState } from "../../verification/RunVerificationState.js";
import type { CoBunConfig } from "@cobun-oven/config";
import type {
  ModelChatInput,
  CoBunToolCall,
  ModelEvent,
  TokenUsage,
} from "@cobun-oven/model-providers";
import type { SessionManager } from "@cobun-oven/session";
import type { CoBunTool, ToolResult } from "@cobun-oven/tools";
import type { UserInteraction } from "../AgentInteraction.js";
import type { AgentState } from "../AgentState.js";
import type { LifecycleHookContext, LifecycleHookEvent } from "../LifecycleHooks.js";
import type { ProjectCommand, ProjectCommandRunner } from "../ProjectCommandExecutor.js";

/** The model entry point shared by primary requests and commit descriptions. */
export type AgentChat = (
  input: ModelChatInput,
  onUsage?: (usage: TokenUsage) => void,
) => AsyncIterable<ModelEvent>;

export interface AgentTurnContext {
  cwd: string;
  state: AgentState;
  config: CoBunConfig;
  sessionManager: SessionManager;
  interaction: UserInteraction;
}

export interface VerificationPorts {
  verification: RunVerificationState;
  captureVerificationInputs(includeOutputs?: boolean): Promise<VerificationSnapshot>;
  checkVerificationInputs(
    expected?: VerificationSnapshot,
    observed?: VerificationSnapshot,
  ): Promise<string | undefined>;
  executeProjectCommand(
    request: ProjectCommand,
    beforeExecute?: () => void,
  ): ReturnType<ProjectCommandRunner>;
  runLifecycleHooks(
    event: LifecycleHookEvent,
    context: LifecycleHookContext,
    beforeExecute?: () => void,
  ): Promise<{ ok: boolean; output?: string }>;
}

export type AgentToolRunner = (
  call: CoBunToolCall,
  signal?: AbortSignal,
  admittedTool?: CoBunTool | ToolInvocation,
  beforeExecute?: () => void,
  onLateResult?: (result: ToolResult) => Promise<void>,
) => Promise<ToolResult>;
