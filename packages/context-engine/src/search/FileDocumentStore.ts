export interface StoredDocument<T> {
  readonly value: T;
  readonly order: number;
}

/** Stores documents by ID and keeps file membership current through upserts. */
export class FileDocumentStore<T extends { id: string }> {
  private readonly documents = new Map<string, StoredDocument<T>>();
  private files?: Map<string, Set<string>>;
  private nextOrder = 0;
  private version = 0;

  /** Check a scan after yielding, before consuming mutable postings or cached vectors. */
  public scanGuard(signal?: AbortSignal) {
    const version = this.version;
    return () => {
      signal?.throwIfAborted();
      if (version !== this.version)
        throw new DOMException("Index changed during retrieval.", "AbortError");
    };
  }

  constructor(private readonly pathOf: (document: T) => string) {}

  public get size(): number {
    return this.documents.size;
  }

  public get(id: string): StoredDocument<T> | undefined {
    return this.documents.get(id);
  }

  public values(): IterableIterator<StoredDocument<T>> {
    return this.documents.values();
  }

  /** Iterate the IDs currently in a file, including while deleting from it. */
  public idsInFile(file: string): Iterable<string> {
    if (!this.files) {
      this.files = new Map();
      for (const { value } of this.documents.values())
        this.addFileMember(this.pathOf(value), value.id);
    }
    return this.files.get(file) ?? [];
  }

  public set(value: T): StoredDocument<T> {
    const previous = this.documents.get(value.id);
    if (this.files) {
      const file = this.pathOf(value);
      if (previous) {
        const previousFile = this.pathOf(previous.value);
        if (previousFile !== file) this.removeFileMember(previousFile, value.id);
      }
      this.addFileMember(file, value.id);
    }
    const entry = { value, order: previous?.order ?? this.nextOrder++ };
    this.version++;
    this.documents.set(value.id, entry);
    return entry;
  }

  public delete(id: string): StoredDocument<T> | undefined {
    const entry = this.documents.get(id);
    if (entry) {
      this.version++;
      this.documents.delete(id);
      this.removeFileMember(this.pathOf(entry.value), id);
    }
    return entry;
  }

  public clear(): void {
    this.version++;
    this.documents.clear();
    this.files = undefined;
    this.nextOrder = 0;
  }

  private addFileMember(file: string, id: string): void {
    const files = this.files;
    if (!files) return;
    let members = files.get(file);
    if (!members) {
      members = new Set();
      files.set(file, members);
    }
    members.add(id);
  }

  private removeFileMember(file: string, id: string): void {
    const files = this.files;
    const members = files?.get(file);
    if (!members) return;
    members.delete(id);
    if (members.size === 0) files?.delete(file);
  }
}
