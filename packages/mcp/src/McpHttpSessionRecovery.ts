/** One legacy HTTP handshake per expired session, shared by independent callers. */
export class McpHttpSessionRecovery {
  private revision = 0;
  private expired = false;
  private pending?: Promise<void>;

  public get generation(): number {
    return this.revision;
  }

  /** Ignore late 404s from requests issued to a previously replaced session. */
  public expire(generation: number): void {
    if (generation !== this.revision) return;
    this.revision++;
    this.expired = true;
  }

  public async ready(initialize: () => Promise<void>, signal?: AbortSignal): Promise<void> {
    if (!this.expired) return;
    if (signal?.aborted) throw new DOMException("MCP request was cancelled.", "AbortError");
    if (!this.pending) {
      this.pending = initialize().then(() => {
        this.expired = false;
      }).finally(() => {
        this.pending = undefined;
      });
    }
    if (!signal) return this.pending;
    const pending = this.pending;
    return new Promise((resolve, reject) => {
      const cancel = () => reject(new DOMException("MCP request was cancelled.", "AbortError"));
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
    });
  }

  /** A new client lifecycle must start after the old handshake has unwound. */
  public async drain(): Promise<void> {
    await this.pending?.catch(() => undefined);
  }
}
