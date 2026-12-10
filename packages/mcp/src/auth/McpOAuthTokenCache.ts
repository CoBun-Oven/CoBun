interface AccessToken {
  accessToken: string;
  expiresAt: number;
}

/** Share one refresh per connection without coupling it to any individual caller. */
export class McpOAuthTokenCache {
  private token: AccessToken | undefined;
  private refreshing: Promise<AccessToken> | undefined;

  public async authorization(
    load: () => Promise<AccessToken>,
    signal: AbortSignal,
  ): Promise<string> {
    signal.throwIfAborted();
    if (this.token && this.token.expiresAt - Date.now() >= 30_000) {
      return `Bearer ${this.token.accessToken}`;
    }
    if (!this.refreshing) {
      const refresh = load().then((token) => {
        if (this.refreshing === refresh) this.token = token;
        return token;
      }).finally(() => {
        if (this.refreshing === refresh) this.refreshing = undefined;
      });
      this.refreshing = refresh;
    }
    const token = await waitForToken(this.refreshing, signal);
    return `Bearer ${token.accessToken}`;
  }

  /** A late 401 for an older token cannot invalidate a token already refreshed. */
  public rejectAuthorization(authorization: string): void {
    if (this.token && authorization === `Bearer ${this.token.accessToken}`) {
      this.token = undefined;
    }
  }

  /** Discard credentials and detach older refreshes when the connection stops. */
  public clear(): void {
    this.token = undefined;
    this.refreshing = undefined;
  }
}

function waitForToken(
  token: Promise<AccessToken>,
  signal: AbortSignal,
): Promise<AccessToken> {
  return new Promise<AccessToken>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    void token.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    if (signal.aborted) onAbort();
  });
}
