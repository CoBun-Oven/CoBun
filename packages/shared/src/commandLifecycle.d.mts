import type { ChildProcessWithoutNullStreams } from "node:child_process";

export interface CommandOutcome {
  exitCode: number | null;
  signal: string | null;
  error?: Error;
  outcomeUnknown?: boolean;
}
export function waitForGroupRetirement(pid: number): Promise<void>;
export function observeCommand(child: ChildProcessWithoutNullStreams): {
  child: ChildProcessWithoutNullStreams;
  stop(): void;
  closed: Promise<CommandOutcome>;
};
