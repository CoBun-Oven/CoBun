import { randomUUID } from "node:crypto";

const MAX_FRAMES = 256;
const MAX_BYTES = 4 * 1024 * 1024;

/** One runtime's immutable, byte-bounded window of already sanitized SSE frames. */
export class WebUiEventReplay {
  public readonly epoch = randomUUID();
  private frames: { wire: string; bytes: number }[] = [];
  private bytes = 0;
  public head = 0;

  public frame(sequence: number, event: unknown): string {
    return `id: ${this.epoch}:${sequence}\ndata: ${JSON.stringify(event)}\n\n`;
  }

  public append(event: unknown): string {
    const next = this.head + 1;
    const wire = this.frame(next, event);
    this.head = next;
    const bytes = Buffer.byteLength(wire);
    this.frames.push({ wire, bytes });
    this.bytes += bytes;
    while (this.frames.length > MAX_FRAMES || this.bytes > MAX_BYTES) {
      this.bytes -= this.frames.shift()!.bytes;
    }
    return wire;
  }

  public get(sequence: number): string | undefined {
    return this.frames[sequence - (this.head - this.frames.length + 1)]?.wire;
  }

  /** A positive legacy cursor cannot identify the runtime that issued it. */
  public resume(cursor?: string): number | undefined {
    if (cursor === undefined) return this.head;
    const prefix = this.epoch + ":";
    const suffix = cursor.startsWith(prefix)
      ? cursor.slice(prefix.length)
      : cursor === "0"
      ? "0"
      : "";
    if (!/^(0|[1-9][0-9]{0,15})$/.test(suffix)) return;
    const after = Number(suffix);
    return after >= this.head - this.frames.length && after <= this.head ? after : undefined;
  }
}
