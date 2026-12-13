type Stream = "stdout" | "stderr";
interface Chunk {
  stream: Stream;
  data: Buffer;
}

/** A shared byte budget retains the newest output across both pipes, in arrival order. */
export class TaskOutput {
  private chunks: (Chunk | undefined)[] = [];
  private head = 0;
  private retained = 0;
  private discarded = 0;
  constructor(private readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid task output limit.");
  }
  get size() {
    return this.retained;
  }
  get dropped() {
    return this.discarded;
  }
  append(stream: Stream, value: Buffer | string): void {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
    if (!data.length) return;
    this.chunks.push({ stream, data });
    this.retained += data.length;
    while (this.retained > this.limit) {
      const first = this.chunks[this.head]!;
      const drop = Math.min(this.retained - this.limit, first.data.length);
      this.retained -= drop;
      this.discarded += drop;
      if (drop === first.data.length) this.chunks[this.head++] = undefined;
      else first.data = first.data.subarray(drop);
    }
    if (this.head >= 128 && this.head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }
  read(): Record<Stream, string> {
    const streams: Record<Stream, Buffer[]> = { stdout: [], stderr: [] };
    for (const chunk of this.chunks) if (chunk) streams[chunk.stream].push(chunk.data);
    const decode = (chunks: Buffer[]) => {
      const bytes = Buffer.concat(chunks);
      let start = 0;
      if (this.discarded) {
        while (start < bytes.length && (bytes[start] & 0xc0) === 0x80)
          start++;
      }
      return bytes.toString("utf8", start);
    };
    return { stdout: decode(streams.stdout), stderr: decode(streams.stderr) };
  }
}
