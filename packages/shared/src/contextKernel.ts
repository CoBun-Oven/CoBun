import { readFileSync } from "node:fs";

/** UTF-16 cuts must not divide a surrogate pair, including at a kernel block boundary. */
export function splitsPair(text: string, offset: number): boolean {
  return (text.charCodeAt(offset) >>> 10) === 55 && (text.charCodeAt(offset - 1) >>> 10) === 54;
}

type Measure = (text: string, start: number, end: number, json: boolean) => number;

/** Exact sixteenths of the local token estimate, excluding enclosing quotes in JSON mode. */
export const scalarCost: Measure = (text, start, end, json) => {
  let weight = 0;
  for (let i = start; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c < 128) {
      if (json && (c < 32 || c === 34 || c === 92))
        weight += c < 8 || c === 11 || (c > 13 && c < 32) ? 30 : 10;
      else weight += 5;
    } else if (c >>> 10 === 54 && i + 1 < end && text.charCodeAt(i + 1) >>> 10 === 55) {
      weight += 16;
      i++;
    } else weight += json && (c >>> 11) === 27 ? 30 : 16;
  }
  return weight;
};

/** One synchronous, private scratch buffer per JS isolate. No host imports or retained text. */
export function loadContextKernel() {
  const module = new WebAssembly.Module(readFileSync(new URL("./context.wasm", import.meta.url)));
  const { memory, input, capacity, measure, output, normalize } =
    new WebAssembly.Instance(module).exports;
  if (
    !(memory instanceof WebAssembly.Memory) || typeof input !== "function"
    || typeof capacity !== "function" || typeof measure !== "function"
    || typeof output !== "function" || typeof normalize !== "function" || capacity() !== 32768
  ) throw Error("Invalid context kernel.");
  const buffer = Buffer.from(memory.buffer, input(), capacity() * 2);
  const cost: Measure = (text, start, end, json) => {
    let total = 0;
    const block = buffer.length / 2;
    try {
      for (let i = start; i < end;) {
        let next = Math.min(end, i + block);
        if (next < end && splitsPair(text, next)) next--;
        buffer.write(text.slice(i, next), "utf16le");
        total += measure(next - i, json ? 1 : 0);
        i = next;
      }
      return total;
    } finally {
      buffer.fill(0, 0, Math.min(buffer.length, (end - start) * 2));
    }
  };
  const destination = Buffer.from(memory.buffer, output(), buffer.length * 2);
  const words = (text: string): string[] => {
    const chunks: string[] = [];
    const block = buffer.length / 2;
    try {
      for (let i = 0; i < text.length; i += block) {
        const bytes = buffer.write(text.slice(i, i + block), "utf16le");
        const used = normalize(bytes / 2, i === 0 ? 0 : text.charCodeAt(i - 1));
        chunks.push(destination.toString("utf16le", 0, used * 2));
      }
      return chunks.join("").split(" ").filter(significant);
    } finally {
      buffer.fill(0, 0, Math.min(buffer.length, text.length * 2));
      destination.fill(0, 0, Math.min(destination.length, text.length * 4));
    }
  };
  return { cost, words };
}

function significant(word: string) {
  return word.length > 1;
}

/** Portable reference, also used for short search queries. */
export function scalarWords(text: string) {
  return text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^a-zA-Z0-9\u4e00-\u9fa5]+/g, " ")
    .toLowerCase().split(" ").filter(significant);
}

let kernel: ReturnType<typeof loadContextKernel> | undefined;
function initialize() {
  try {
    return loadContextKernel();
  } catch {
    return { cost: scalarCost, words: scalarWords };
  }
}

/** Keep short strings local and initialize the kernel only for substantial input. */
export const textCost: Measure = (text, start, end, json) =>
  (end - start < 512 ? scalarCost : (kernel ??= initialize()).cost)(text, start, end, json);

/** Lowercase and split identifier text without losing terms spanning two blocks. */
export function identifierWords(text: string) {
  // A single already-normalized term needs no copying or case conversion.
  if (text.length >= 256 && !/[^a-z0-9\u4e00-\u9fa5]/.test(text)) return [text];
  return (text.length < 256 ? scalarWords : (kernel ??= initialize()).words)(text);
}
