/** A provider-neutral option shown by an agent interaction surface. */
export interface AgentPromptOption {
  value: string;
  label: string;
  hint?: string;
  deleteDisabled?: boolean;
}

/** The small prompt surface the core agent may need during a turn. */
export interface AgentPromptPort {
  askSelect(
    message: string,
    options: AgentPromptOption[],
    config?: { signal?: AbortSignal },
  ): Promise<string | null>;
  askText(
    message: string,
    initialValue?: string,
    config?: { signal?: AbortSignal },
  ): Promise<string | null>;
  askMultiSelect(
    message: string,
    options: AgentPromptOption[],
    config?: { signal?: AbortSignal },
  ): Promise<string[] | null>;
}

/** Progress is deliberately a port so the core never imports a TUI. */
export interface AgentProgressPort {
  start(message: string): void;
  stop(): void;
}

/** The only user-facing surface required by the core agent. */
export interface UserInteraction {
  askApproval(reason: string, preview?: string, signal?: AbortSignal): Promise<boolean>;
  askToolApproval?(request: {
    toolCallId: string;
    toolName: string;
    reason: string;
    preview?: string;
    agentId?: string;
    agentRole?: string;
  }, signal?: AbortSignal): Promise<boolean>;
  reviewFileChange?(request: {
    filePath: string;
    before: string | null;
    after: string;
    agentId?: string;
    agentRole?: string;
  }, signal?: AbortSignal): Promise<boolean>;
  prompt?: AgentPromptPort;
  progress?: AgentProgressPort;
  formatThought?(text: string): string;
  formatMarkdown?(text: string): string;
  showText(text: string): void;
  showDiff(
    filePath: string,
    before: string | null,
    after: string,
  ): void | Promise<void>;
}

/** Cancel an outstanding prompt even when an embedded interaction ignores the optional signal. */
export async function waitForAgentAnswer<T>(
  signal: AbortSignal | undefined,
  ask: () => T | Promise<T>,
): Promise<T> {
  if (!signal) return ask();
  signal.throwIfAborted();
  let abort!: () => void;
  try {
    const answer = await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      // Forward the host's eventual result separately so cancellation can settle this wait first.
      Promise.resolve(ask()).then(resolve, reject);
    });
    signal.throwIfAborted();
    return answer;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
