/** Only projected proposal data crosses the desktop boundary. */
export interface Proposal {
  model: string;
  status: "completed" | "failed" | "aborted";
  text: string;
  cost?: number;
  elapsedMs?: number;
  verification?: string;
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
  changes: Array<{ file: string; patch: string | null }>;
}
export interface ComparisonSnapshot {
  unchanged?: boolean;
  provider: string;
  choices: Array<{ id: string; label: string; estimate: number }>;
  canEdit: boolean;
  git: boolean;
  limit: number;
  revision: string;
  run?: {
    id: string;
    running: boolean;
    stopping: boolean;
    failed: boolean;
    restored?: boolean;
    retryBudget?: number;
    stale?: boolean;
    applicable?: number[];
    applied?: number;
    changeRevision?: string;
    saveFailed?: boolean;
    prompt: string;
    models: string[];
    edits: boolean;
    results: Array<Proposal | null>;
  };
}
