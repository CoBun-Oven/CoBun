export interface FileBackup {
  path: string;
  originalContent: string | null; // null if the file did not exist before
  originalHash?: string;
  /** Expected file after the edit. Null means the edit's final state is unverified. */
  expectedHash?: string | null;
}

export interface Checkpoint {
  id: string;
  sessionId: string;
  timestamp: string;
  toolCallId: string;
  backups: FileBackup[];
}
