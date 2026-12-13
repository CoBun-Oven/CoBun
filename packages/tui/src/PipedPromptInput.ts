import { createInterface, type Interface } from "node:readline";
import type { Readable } from "node:stream";

type Answer = (line: string | null) => void;

/** A REPL and its nested prompts share one decoder for the lifetime of a piped input stream. */
export class PipedPromptInput {
  private reader?: Interface;
  private readonly waiting = new Set<Answer>();
  private readonly buffered: string[] = [];
  private offset = 0;
  private ended = false;
  private error?: Error;

  constructor(private readonly input: Readable) {}

  /** Read in prompt order. A cancelled prompt leaves the next input line available. */
  async read(signal?: AbortSignal): Promise<string | null> {
    if (signal?.aborted) return null;
    if (this.error) throw this.error;
    if (this.offset < this.buffered.length) {
      const line = this.buffered[this.offset++];
      if (this.offset === this.buffered.length) {
        this.buffered.length = 0;
        this.offset = 0;
      }
      return line;
    }
    if (this.ended || this.input.readableEnded || this.input.destroyed) return null;
    return new Promise<string | null>((resolve, reject) => {
      const answer: Answer = line => {
        this.waiting.delete(answer);
        signal?.removeEventListener("abort", abort);
        if (!this.ended && !this.waiting.size) this.reader?.pause();
        if (this.error) reject(this.error);
        else resolve(line);
      };
      const abort = () => answer(null);
      this.waiting.add(answer);
      signal?.addEventListener("abort", abort, { once: true });
      if (!this.reader) {
        this.reader = createInterface({ input: this.input, terminal: false, crlfDelay: Infinity });
        this.reader.on("line", line => {
          const next = this.waiting.values().next();
          if (next.done) this.buffered.push(line);
          else next.value(line);
        });
        const onInputClose = () => this.reader?.close();
        this.input.once("close", onInputClose);
        this.reader.once("close", () => {
          this.input.off("close", onInputClose);
          this.finish();
        });
        this.reader.once("error", error => {
          this.error = error;
          this.close();
        });
      }
      this.reader.resume();
    });
  }

  /** Release stdin even when the command exits before its pipe is closed. */
  close(): void {
    this.reader?.close();
    this.finish();
    this.buffered.length = 0;
    this.offset = 0;
  }

  private finish(): void {
    this.ended = true;
    for (const answer of this.waiting) answer(null);
  }
}
