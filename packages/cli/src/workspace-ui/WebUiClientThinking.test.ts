import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { appendThinkingText } from "./WebUiClientThinking.js";

function createFakeThinkingBody() {
  const nodes: Array<{ nodeType: number; data: string; appendData: (chunk: string) => void }> = [];
  let text = "";
  let scrollHeight = 200;
  const clientHeight = 200;
  let scrollTop = 0;

  const makeTextNode = (initial: string) => {
    const node = {
      nodeType: 3,
      data: initial,
      appendData(chunk: string) {
        node.data += chunk;
        text += chunk;
        scrollHeight += chunk.length * 4;
      },
    };
    return node;
  };

  const body = {
    dataset: {} as Record<string, string | undefined>,
    get childNodes() {
      return nodes;
    },
    get firstChild() {
      return nodes[0] ?? null;
    },
    get textContent() {
      return text;
    },
    set textContent(value: string) {
      text = value;
      nodes.length = 0;
      if (value) nodes.push(makeTextNode(value));
      // Mirror WebKit resetting scrollTop when textContent replaces child nodes.
      scrollTop = 0;
      scrollHeight = Math.max(200, value.length * 4);
    },
    append(node: { nodeType: number; data: string; appendData: (chunk: string) => void }) {
      nodes.push(node);
      text += node.data;
      scrollHeight += node.data.length * 4;
    },
    get scrollHeight() {
      return scrollHeight;
    },
    get clientHeight() {
      return clientHeight;
    },
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value: number) {
      scrollTop = value;
    },
  };

  const origDoc = globalThis.document;
  (globalThis as unknown as { document: unknown }).document = {
    createTextNode: makeTextNode,
  };

  return {
    body: body as unknown as HTMLElement,
    restore() {
      (globalThis as unknown as { document: unknown }).document = origDoc;
    },
  };
}

describe("appendThinkingText", () => {
  it("mutates a single Text node in place and follows the bottom when already near bottom", () => {
    const harness = createFakeThinkingBody();
    try {
      const { body } = harness;
      body.dataset.placeholder = "true";
      body.textContent = "Thinking…";

      appendThinkingText(body, "First step of reasoning. ".repeat(10));
      expect(body.dataset.placeholder).toBeUndefined();
      const firstNode = body.firstChild;
      expect(firstNode).not.toBeNull();
      const afterFirstHeight = body.scrollHeight;
      expect(body.scrollTop).toBe(afterFirstHeight);

      appendThinkingText(body, "Second step of reasoning. ".repeat(10));
      expect(body.firstChild).toBe(firstNode);
      expect(body.scrollTop).toBe(body.scrollHeight);
      expect(body.textContent).toContain("First step");
      expect(body.textContent).toContain("Second step");
    } finally {
      harness.restore();
    }
  });

  it("preserves exact scrollTop when the user scrolls up to read streaming reasoning", () => {
    const harness = createFakeThinkingBody();
    try {
      const { body } = harness;
      appendThinkingText(body, "A".repeat(120));
      expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
      expect(body.scrollTop).toBe(body.scrollHeight);

      // User manually scrolls up to inspect the earlier part of the thought process.
      body.scrollTop = 90;
      const firstNode = body.firstChild;

      appendThinkingText(body, "B".repeat(60));
      expect(body.firstChild).toBe(firstNode);
      expect(body.scrollTop).toBe(90);

      appendThinkingText(body, "C".repeat(40), true);
      expect(body.scrollTop).toBe(90);
      expect(body.textContent).toContain("\n\n" + "C".repeat(40));
    } finally {
      harness.restore();
    }
  });
});
