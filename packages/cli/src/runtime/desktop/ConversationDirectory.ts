import { desktopBudget, machineResources } from "./DesktopResources.js";
import { randomUUID } from "node:crypto";
import { projectPathKey } from "../../workspace-protocol/ProjectHandoff.js";
import type { ConversationEndpoint, Supervisor, Destination, View } from "./WorkspaceChannel.js";

interface Entry {
  owner: Supervisor;
  path: string;
  endpoint: ConversationEndpoint;
}
interface Navigation {
  id: string;
  source: Entry;
  controller: AbortController;
  prepared?: { entry: Entry; language: View["language"]; created: boolean };
}
interface Factory {
  open(target: Destination, host: Supervisor, signal: AbortSignal): Promise<ConversationEndpoint>;
  lastSession?(path: string): string | undefined;
  resources?: typeof machineResources;
  updates?: boolean;
  shutdown(): void;
}

const same = (a: string, b: string) => projectPathKey(a) === projectPathKey(b);

/** Owns foreground selection independently of running turns. At most one idle Task is kept warm. */
export class ConversationDirectory {
  private readonly finished: NonNullable<View["finished"]> = [];
  private readonly byOwner = new Map<Supervisor, Entry>();
  private get entries() {
    return this.byOwner.values();
  }
  private readonly draining = new Set<Promise<void>>();
  private readonly lifetime = new AbortController();
  private current?: Entry;
  private lastTask?: string;
  private language: View["language"] = "en";
  private readonly requests = new Map<string, Navigation>();
  private transaction?: Navigation;
  private readonly opening = new Set<Promise<Entry>>();
  private expiry?: NodeJS.Timeout;
  private warm?: Entry;

  public constructor(private readonly home: string, private readonly factory: Factory) {}
  public get idle() {
    return !this.opening.size && !this.draining.size && !this.requests.size
      && !this.lifetime.signal.aborted
      && [...this.entries].every(({ endpoint }) =>
        !endpoint.activity.busy && !endpoint.activity.running
      );
  }
  public get active() {
    return this.current?.endpoint;
  }
  public async start(language: View["language"]) {
    this.language = language;
    const entry = await this.open(
      { path: this.home, language, fresh: false },
      this.lifetime.signal,
    );
    if (this.lifetime.signal.aborted || !this.byOwner.has(entry.owner)) return;
    this.current = entry;
    this.publish();
  }
  private get budget() {
    return desktopBudget((this.factory.resources ?? machineResources)());
  }
  /** Sample at dispatch, including after long idle periods. Never evict an admitted turn. */
  public get atCapacity() {
    const chat = this.current && same(this.current.path, this.home);
    const limit = chat ? this.budget.chats : this.budget.tasks;
    let count = 0;
    for (const entry of this.entries) {
      if (
        entry.endpoint.activity.running && same(entry.path, this.home) === chat && ++count >= limit
      )
        return true;
    }
    return false;
  }
  public get switching() {
    return !!this.transaction;
  }
  /** Bind preparation and completion to a single authenticated HTTP request. */
  public beginNavigation() {
    if (this.transaction || !this.current || this.lifetime.signal.aborted)
      throw Error("Workspace switch unavailable.");
    const tx: Navigation = {
      id: randomUUID(),
      source: this.current,
      controller: new AbortController(),
    };
    // Layout writes and project metadata share this HTTP route. Acquire the foreground
    // only when the validated project action actually requests a destination.
    this.requests.set(tx.id, tx);
    return { id: tx.id, finish: (success: boolean) => this.finishNavigation(tx, success) };
  }
  // Only the current navigation can be waiting. Superseded callers detach immediately,
  // even if both old processes are still starting or shutting down.
  private resume?: () => void;
  private async open(target: Destination, signal: AbortSignal) {
    while (!same(target.path, this.home) && this.opening.size + this.draining.size >= 2) {
      signal.throwIfAborted();
      await new Promise<void>(resolve => {
        const wake = () => {
          signal.removeEventListener("abort", wake);
          this.resume = undefined;
          resolve();
        };
        this.resume = wake;
        signal.addEventListener("abort", wake, { once: true });
      });
    }
    signal.throwIfAborted();
    this.lifetime.signal.throwIfAborted();
    const opened = this.createEntry(target, signal);
    this.opening.add(opened);
    const done = () => {
      this.opening.delete(opened);
      this.resume?.();
    };
    void opened.then(done, done);
    return opened;
  }
  private async createEntry(target: Destination, signal: AbortSignal) {
    let exited = false;
    const owner: Supervisor = {
      navigate: async (destination, id) => {
        const tx = this.requests.get(id);
        if (!tx || this.transaction || tx.source.owner !== owner || tx.source !== this.current)
          throw Error("The workspace changed.");
        this.transaction = tx;
        // Unwind the source action immediately. The directory retains ownership of
        // a slow worker until createEntry has closed it, even if the caller is gone.
        const { signal } = tx.controller;
        const interrupted = new Promise<never>((_, reject) => {
          signal.onabort = () => reject(Error("Workspace switch interrupted."));
        });
        try {
          await Promise.race([this.prepare(tx, destination), interrupted]);
        } finally {
          signal.onabort = null;
        }
      },
      report: activity => {
        const entry = this.byOwner.get(owner);
        if (!entry) return;
        const previous = entry.endpoint.activity;
        // An idle snapshot or an exited worker is not a successful turn receipt.
        if (
          entry !== this.current && previous.running && previous.sessionId === activity.sessionId
          && activity.outcome && activity.turnId && activity.turnId === previous.turnId
        ) {
          this.finished.unshift({
            path: entry.path,
            sessionId: activity.sessionId,
            turnId: activity.turnId,
            outcome: activity.outcome,
          });
          this.finished.length = Math.min(32, this.finished.length);
        }
        entry.endpoint.activity = activity;
        if (
          !activity.outcome && previous.turnId === activity.turnId
          && previous.running === activity.running
          && previous.sessionId === activity.sessionId
          && Boolean(previous.approval) === Boolean(activity.approval)
        )
          return;
        if (
          entry !== this.current && entry !== this.transaction?.prepared?.entry && !activity.running
          && entry !== this.warm
        )
          this.retire(entry);
        this.publish();
      },
      exited: () => {
        exited = true;
        const entry = this.byOwner.get(owner);
        if (!entry) return;
        this.byOwner.delete(owner);
        const tx = this.transaction;
        if (tx && (tx.prepared?.entry === entry || tx.source === entry))
          this.finishNavigation(tx, false);
        if (this.current === entry) {
          this.requests.clear();
          this.current = [...this.entries].reverse().find(item => same(item.path, this.home));
          if (!this.current && !this.lifetime.signal.aborted) {
            void this.start(this.language).catch(() => this.factory.shutdown());
            return;
          }
        }
        this.publish();
      },
      shutdown: () => {
        if (this.current?.owner === owner) this.factory.shutdown();
      },
    };
    const endpoint = await this.factory.open(target, owner, signal);
    if (signal.aborted || exited) {
      await endpoint.close();
      throw Error("Workspace switch interrupted.");
    }
    const entry = { path: target.path, endpoint, owner };
    this.byOwner.set(owner, entry);
    return entry;
  }
  private async prepare(tx: Navigation, target: Destination) {
    const requested = target.sessionId
      ?? (!target.fresh && !target.transfer ? this.factory.lastSession?.(target.path) : undefined);
    const cached = !target.fresh && !target.transfer
      && [...this.entries].reverse().find(entry =>
        same(entry.path, target.path)
        && (!requested || entry.endpoint.activity.sessionId === requested)
      );
    const entry = cached || await this.open(target, tx.controller.signal);
    if (tx !== this.transaction || !this.byOwner.has(entry.owner)) {
      if (!cached) this.retire(entry);
      throw Error("Workspace switch interrupted.");
    }
    tx.prepared = { entry, language: target.language, created: !cached };
  }
  /** Commit only after the source has accepted the move and completed its response. */
  private finishNavigation(tx: Navigation, success: boolean) {
    this.requests.delete(tx.id);
    if (this.transaction !== tx) return;
    this.transaction = undefined;
    const pending = tx.prepared;
    if (!pending || !success) tx.controller.abort();
    if (!pending) return;
    if (success) {
      this.requests.clear();
      const previous = this.current;
      this.current = pending.entry;
      this.language = pending.language;
      if (!same(this.current.path, this.home)) this.lastTask = this.current.path;
      clearTimeout(this.expiry);
      this.warm = undefined;
      const warmTaskMs = this.budget.warmMs;
      if (
        warmTaskMs && previous && !same(previous.path, this.home)
        && same(this.current.path, this.home)
        && !previous.endpoint.activity.running
      ) {
        this.warm = previous;
        this.expiry = setTimeout(() => {
          this.warm = undefined;
          if (
            this.current !== previous && this.transaction?.prepared?.entry !== previous
            && !previous.endpoint.activity.running
          ) this.retire(previous);
        }, warmTaskMs);
        this.expiry.unref();
      }
      this.byOwner.delete(this.current.owner);
      this.byOwner.set(this.current.owner, this.current);
    } else if (pending.created) this.retire(pending.entry);
    for (const entry of this.entries) {
      if (entry !== this.current && entry !== this.warm && !entry.endpoint.activity.running)
        this.retire(entry);
    }
    this.publish();
  }
  private publish() {
    const active = [...this.entries].filter(item => item.endpoint.activity.running);

    for (const item of this.entries) {
      item.endpoint.update({
        updates: this.factory.updates,
        visible: item === this.current,
        language: this.language,
        lastTask: this.lastTask,
        ...(this.finished.length ? { finished: this.finished.slice() } : {}),
        running: active.filter(other => other !== item)
          .map(other => ({
            path: other.path,
            ...(other.endpoint.activity.turnId ? { turnId: other.endpoint.activity.turnId } : {}),
            sessionId: other.endpoint.activity.sessionId,
            ...(other.endpoint.activity.approval ? { approval: true } : {}),
          })),
      });
    }
  }
  private retire(entry: Entry) {
    if (!this.byOwner.delete(entry.owner)) return;
    const done = entry.endpoint.close();
    this.draining.add(done);
    const closed = () => {
      this.draining.delete(done);
      this.resume?.();
    };
    void done.then(closed, closed);
  }
  public async close() {
    this.lifetime.abort();
    clearTimeout(this.expiry);
    this.current = undefined;
    this.requests.clear();
    this.transaction?.controller.abort();
    this.transaction = undefined;
    for (const entry of this.entries) this.retire(entry);
    await Promise.allSettled(this.opening);
    await Promise.allSettled(this.draining);
  }
}
