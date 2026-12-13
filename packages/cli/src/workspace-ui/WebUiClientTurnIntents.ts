type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Keep one ID per unconfirmed submission, scoped to this browser tab and workspace. */
export function createTurnIntents(storage: () => TabStorage, crypto: Crypto) {
  const pending = new Map<string, string>();
  async function match(scope: string, identity: readonly unknown[], create: boolean) {
    const serialized = JSON.stringify([scope, ...identity]);
    let key = serialized;
    let persistent = false;
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
      key = "cobun.webui.turn."
        + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
      persistent = true;
    } catch {
      // On origins without Web Crypto, match the exact input in memory only.
    }
    let previous = pending.get(key);
    if (!previous && persistent) {
      try {
        const saved = storage().getItem(key);
        if (saved && /^[a-zA-Z0-9_-]{8,100}$/.test(saved)) previous = saved;
      } catch { /* A tab with disabled storage can still retry in memory. */ }
    }
    if (!previous && !create) return undefined;
    const id = previous ?? (crypto.randomUUID?.() || Array.from(
      crypto.getRandomValues(new Uint8Array(16)),
      n => n.toString(16).padStart(2, "0"),
    ).join(""));
    pending.set(key, id);
    if (persistent && !previous) {
      try {
        storage().setItem(key, id);
      } catch { /* Keep the in-memory entry. */ }
    }
    return {
      id,
      retry: Boolean(previous),
      clear() {
        if (pending.get(key) !== id) return;
        pending.delete(key);
        if (persistent) {
          try {
            if (storage().getItem(key) === id) storage().removeItem(key);
          } catch { /* Storage may be disabled during the request. */ }
        }
      },
    };
  }
  return Object.assign(
    async (scope: string, identity: readonly unknown[]) => (await match(scope, identity, true))!,
    { find: (scope: string, identity: readonly unknown[]) => match(scope, identity, false) },
  );
}
