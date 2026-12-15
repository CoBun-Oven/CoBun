import { CoBunMessage } from "@cobun-oven/model-providers";

export interface AgentState {
  sessionId: string;
  task: string;
  history: CoBunMessage[];
  relevantFiles: Array<{ path: string; reason: string; readOnly?: boolean; pinned?: boolean }>;
  done: boolean;
  attemptCount: number;
  maxAttempts: number;
}

export function createInitialState(
  sessionId: string,
  task: string,
  maxAttempts = 8,
): AgentState {
  return {
    sessionId,
    task,
    history: [],
    relevantFiles: [],
    done: false,
    attemptCount: 0,
    maxAttempts,
  };
}
