import type { LocalRuntimeState } from "../LocalRuntimeState.js";

type Selection = Pick<
  LocalRuntimeState,
  "lastSessionId" | "lastProvider" | "lastModel" | "lastModelManual"
>;

/** Keep only the conversation cursor local while preparing or running in the background.
 * Permission, language and search settings are explicit user actions and are never replayed.
 */
export class ConversationSelection {
  private cursor: Selection = {};
  private publication?: Selection;
  constructor(private visible = false) {}
  /** Split a patch at the persistence boundary, including provider changes during startup. */
  public record(
    patch: LocalRuntimeState,
    persist?: (update: LocalRuntimeState) => void,
  ): LocalRuntimeState {
    const { lastSessionId, lastProvider, lastModel, lastModelManual, ...settings } = patch;
    const update = this.visible ? patch : settings;
    if (Object.keys(update).length) persist?.(update);
    if (
      lastSessionId !== undefined || lastProvider !== undefined || lastModel !== undefined
      || lastModelManual !== undefined
    )
      this.publication = undefined;
    if (lastSessionId !== undefined) this.cursor.lastSessionId = lastSessionId;
    if (
      (lastProvider !== undefined && lastProvider !== this.cursor.lastProvider)
      || (lastModel !== undefined && lastModel !== this.cursor.lastModel)
    ) delete this.cursor.lastModelManual;
    if (lastProvider !== undefined) this.cursor.lastProvider = lastProvider;
    if (lastModel !== undefined) this.cursor.lastModel = lastModel;
    if (lastModelManual !== undefined) this.cursor.lastModelManual = lastModelManual;
    return update;
  }
  /** Only an actual transition to foreground publishes a stored cursor. */
  public setVisible(visible: boolean): Selection | undefined {
    if (visible === this.visible) return;
    this.visible = visible;
    this.publication = visible && this.cursor.lastSessionId ? { ...this.cursor } : undefined;
    return this.publication;
  }
  /** A queued activation write becomes stale on a switch or a newer selection. */
  public current(snapshot: Selection) {
    return this.publication === snapshot;
  }
}
