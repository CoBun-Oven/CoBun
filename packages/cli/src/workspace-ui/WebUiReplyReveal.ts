/** Plan a short catch-up for an already delivered Responses burst. Offsets are UTF-16
 * boundaries of whole graphemes, so a frame never cuts a combining mark or a joined emoji.
 */
export function planReplyReveal(text: string, start: number) {
  if (text.length < 6 || text.length > 8192 || typeof Intl.Segmenter !== "function") return;
  const ends: number[] = [];
  for (
    const { index, segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
      text,
    )
  ) {
    ends.push(index + segment.length);
  }
  if (ends.length < 6) return;
  const duration = Math.min(640, (ends.length - 1) * 24);
  return (now: number) => {
    const fraction = Math.max(0, Math.min(1, (now - start) / duration));
    return ends[Math.floor(fraction * (ends.length - 1))];
  };
}

interface ReplyView {
  messageTotal: number;
  streamText: string;
  pendingDelta: string;
  stickToBottom: boolean;
  streaming: { savedText?: string; textBody: HTMLElement } | null;
}

/** Only the live view is paced. Receiving, saving, tool execution and usage stay synchronous. */
export function createReplyReveal(
  state: ReplyView,
  plan: typeof planReplyReveal,
  render: (body: HTMLElement, value: string, streaming: boolean) => void,
  follow: () => void,
) {
  let active: {
    body: HTMLElement;
    turnId: string;
    firstPosition: number;
    text: string;
    offset: number;
    at: (now: number) => number;
    streaming: boolean;
    lastPaint: number;
  } | undefined;
  let frame = 0;
  let announced: { body: HTMLElement; firstPosition: number } | undefined;

  function announce() {
    const live = state.streaming;
    if (live && !live.savedText && !state.streamText && !state.pendingDelta) {
      announced = { body: live.textBody, firstPosition: state.messageTotal };
    }
  }

  function receive(text: string, reset: boolean) {
    if (!state.streaming) return;
    if (reset) {
      finish();
      state.pendingDelta = state.streamText = "";
      delete state.streaming.savedText;
      state.streaming.textBody.replaceChildren();
      state.streaming.textBody.hidden = true;
    }
    state.pendingDelta += text;
  }

  function finish() {
    announced = undefined;
    if (!active) return;
    cancelAnimationFrame(frame);
    const { body, text, streaming } = active;
    active = undefined;
    if (body.isConnected) {
      render(body, text, streaming);
      follow();
    }
  }

  function advance() {
    if (!active) return;
    const { body, text, at } = active;
    const now = performance.now();
    const offset = at(now);
    if (!body.isConnected || offset === text.length || document.hidden) return finish();
    // Bound markdown work even on high refresh rate displays.
    if (offset > active.offset && now - active.lastPaint >= 20) {
      active.lastPaint = now;
      active.offset = offset;
      render(body, text.slice(0, offset), true);
      follow();
    }
    frame = requestAnimationFrame(advance);
  }

  function start(body: HTMLElement, text: string, turnId: string) {
    const burst = announced;
    finish();
    if (!burst || burst.body !== body || !state.stickToBottom) return false;
    const { firstPosition } = burst;
    if (!turnId || document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return false;
    const at = plan(text, performance.now());
    if (!at) return false;
    active = {
      body,
      turnId,
      firstPosition,
      text,
      offset: 0,
      at,
      streaming: true,
      lastPaint: -Infinity,
    };
    advance();
    return true;
  }

  // A terminal receipt can rebuild history in the very same paint as the first delta.
  // Never restart the clock or replay a restored session, a correction, or an older answer.
  function adopt(body: HTMLElement, text: string, turnId?: string, position?: number) {
    if (!active || active.text !== text) return false;
    if (
      turnId
        ? turnId !== active.turnId
        : position === undefined || position < active.firstPosition
    ) return false;
    active.body = body;
    active.streaming = false;
    render(body, text.slice(0, active.offset), true);
    return true;
  }
  return { start, finish, adopt, receive, announce };
}
