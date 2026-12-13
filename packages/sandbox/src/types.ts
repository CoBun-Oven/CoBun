export interface FileBackup {
  path: string;
  originalContent: string | null; // null if the file did not exist before
  originalHash?: string;
  originalMode?: number;
  expectedMode?: number;
  /** A digest or "absent" for a confirmed deletion. Null denotes an unconfirmed write. */
  expectedHash?: string | null;
}

export interface Checkpoint {
  id: string;
  sessionId: string;
  timestamp: string;
  toolCallId: string;
  patchGroup?: string;
  backups: FileBackup[];
}
