import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { summarizeWebUiReview } from "./WebUiReview.js";

const saved = (id: string, path: string) => ({
  id,
  toolName: path.endsWith(".mp4") ? "generate_video" : "generate_image",
  status: "success",
  startedAt: "2026-12-21T10:00:00Z",
  outputJson: JSON.stringify({
    ok: true,
    messageId: "answer-" + id,
    data: { status: "saved", path },
    metadata: { private: "not rendered" },
  }),
});
const write = (path: string, id = path) => ({
  path,
  id,
  diff: "+content",
  createdAt: "2026-12-21T10:01:00Z",
});

describe("workspace review snapshots", () => {
  it("keeps saved files and reply ownership after activity, change and checkpoint windows roll over", () => {
    const later = Array.from({ length: 400 }, (_, i) => String(i));
    const review = summarizeWebUiReview({
      fileChanges: [write("report.pdf"), ...later.map(i => write("src/file-" + i + ".ts"))],
      toolCalls: [
        saved("draw", "lake.png"),
        { id: "writer", status: "success", toolName: "write_file" },
        ...later.map(id => ({
          id,
          toolName: "list_files",
          status: "success",
          outputJson: "not rendered",
        })),
      ],
      checkpoints: [
        { id: "start", toolCallId: "writer", files: ["report.pdf", "invented.docx"] },
        ...later.map(id => ({ id, toolCallId: id, files: ["src/file-" + id + ".ts"] })),
      ],
    });
    expect(review.toolCalls.length).toBe(100);
    expect(review.fileChanges.length).toBe(80);
    expect(review.checkpoints.length).toBe(40);
    expect(review.outputs.media).toEqual([{
      id: "draw",
      path: "lake.png",
      messageId: "answer-draw",
      createdAt: "2026-12-21T10:00:00Z",
    }]);
    expect(review.outputs.files.filter(f => f.deliverable)).toEqual([{
      id: "report.pdf",
      path: "report.pdf",
      toolCallId: "writer",
      deliverable: true,
      createdAt: "2026-12-21T10:01:00Z",
    }]);
    expect(JSON.stringify(review)).not.toContain("not rendered");
  });

  it("allows explicit delivery of written sources and excludes private and unsupported files", () => {
    const documents = [
      "summary.PDF",
      "slides.pptx",
      "web/index.html",
      "notes.md",
      "data.csv",
      "table.xlsx",
      "logo.svg",
      "voice.wav",
    ];
    const publicSources = ["src/main.ts", "package.json", "dist/index.html"];
    const hidden = [
      "node_modules/a/readme.md",
      ".cache/a.png",
      "../outside.md",
      "keys.pem",
      "credentials.json",
    ];
    const selection = summarizeWebUiReview({
      fileChanges: [...documents, ...publicSources, ...hidden].map(path => write(path)),
    }, ["src/main.ts", "not-written.pdf", ...hidden]).outputs.files;
    expect(selection.map(file => file.path).sort()).toEqual(
      [...documents, ...publicSources].sort(),
    );
    expect(selection.filter(file => file.deliverable).map(file => file.path).sort())
      .toEqual([...documents, "src/main.ts"].sort());
  });

  it("uses the newest write and generation, including deletions outside the recent diff window", () => {
    const deleted = (path: string) => ({
      ...write(path),
      diff: "--- a/" + path + "\n+++ /dev/null\n",
    });
    const review = summarizeWebUiReview({
      fileChanges: [
        write("one.png"),
        deleted("one.png"),
        deleted("two.png"),
        write("two.png", "latest"),
        ...Array.from({ length: 90 }, (_, i) => write("src/work.ts", "edit-" + i)),
      ],
      toolCalls: [
        saved("first", "one.png"),
        saved("earlier", "two.png"),
        saved("second", "two.png"),
        { ...saved("failed", "ghost.mp4"), status: "failed" },
        { ...saved("bogus", "secret.png"), toolName: "generate_video" },
      ],
    }, ["one.png"]);
    expect(review.outputs.media.map(item => item.id)).toEqual(["second"]);
    expect(review.outputs.files.map(item => item.id)).toEqual(["edit-89", "latest"]);
  });
  it("only allows a verified image saved after deletion to reappear", () => {
    const deleted = { ...write("a.png"), diff: "deleted file mode 100644" };
    const newer = { ...saved("new", "a.png"), endedAt: "2026-12-21T10:01:10Z" };
    const { outputs } = summarizeWebUiReview({ fileChanges: [deleted], toolCalls: [newer] });
    expect(outputs.media.map(item => item.id)).toEqual(["new"]);
    expect(outputs.files).toEqual([]);
  });

  it("filters sensitive names before projection and never normalizes a mismatched owner", () => {
    const secret = "sk-" + "t".repeat(25);
    const name = secret + ".png";
    const review = summarizeWebUiReview({
      toolCalls: [
        saved("private", name),
        saved("bad  id", "one.png"),
        {
          ...saved("malformed", "two.png"),
          outputJson: JSON.stringify({
            ok: true,
            messageId: "  altered",
            data: { status: "saved", path: "two.png" },
          }),
        },
        {
          ...saved("hidden", "three.png"),
          outputJson: JSON.stringify({
            ok: true,
            messageId: secret,
            data: { status: "saved", path: "three.png" },
          }),
        },
      ],
      fileChanges: [write(name, "write")],
      checkpoints: [{ id: "checkpoint", files: [name] }],
    });
    expect(JSON.stringify(review)).not.toContain(secret);
    expect(review.outputs).toEqual({ media: [], files: [] });
    expect(review.toolCalls.some(item => "messageId" in item)).toBe(false);
  });

  it("counts available unique outputs, not deleted entries, against each limit", () => {
    const ids = Array.from({ length: 302 }, (_, i) => "file-" + i);
    const review = summarizeWebUiReview({
      fileChanges: [
        ...ids.map(id => write(id + ".pdf", id)),
        { ...write("file-300.png"), diff: "deleted file mode 100644" },
        { ...write("file-301.png"), diff: "deleted file mode 100644" },
      ],
      toolCalls: ids.map(id => saved(id, id + ".png")),
    });
    expect(review.outputs.files.length).toBe(300);
    expect(review.outputs.files.at(-1)?.id).toBe("file-2");
    expect(review.outputs.media.length).toBe(300);
    expect(review.outputs.media.at(-1)?.id).toBe("file-0");
  });
});

it("links a saved edit only to the same original, excluding digests and unavailable paths", () => {
  const image = (name: string, hash: string, parent?: string) => ({
    ...saved(name, name),
    outputJson: JSON.stringify({
      ok: true,
      data: { status: "saved", path: name },
      metadata: {
        imageSha256: hash.repeat(64),
        sourceImage: parent ? { path: parent, digest: "a".repeat(64) } : undefined,
      },
    }),
  });
  const edit = image("new.png", "b", "old.png");
  for (const [hash, expected] of [["a", "old.png"], ["c", null]] as const) {
    const { media } = summarizeWebUiReview({ toolCalls: [image("old.png", hash), edit] }).outputs;
    expect(media[0].sourceImage).toBe(expected);
    expect(JSON.stringify(media)).not.toContain("a".repeat(64));
  }
  const orphan = summarizeWebUiReview({ toolCalls: [edit] }).outputs.media;
  expect(orphan[0].sourceImage).toBe(null);
  expect(JSON.stringify(orphan)).not.toContain("old.png");
});
