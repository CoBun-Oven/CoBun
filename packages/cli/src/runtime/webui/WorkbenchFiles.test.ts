import { byteRange } from "./WorkbenchStreams.js";
import { crc32, deflateRawSync } from "node:zlib";
import { rejects } from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ConfigSchema } from "@cobun-oven/config";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../../scripts/testing/support.mjs";
import type { WebUiOptions } from "./WebUiContracts.js";
import { WorkbenchRequest, workbenchLayout, workbenchRequest } from "./WorkbenchFiles.js";

describe("Desktop workbench", () => {
  let home: string;
  let options: WebUiOptions;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cobun-desk-"));
    mkdirSync(join(home, ".cobun"));
    const cwd = join(home, "project");
    mkdirSync(join(cwd, "src"), { recursive: true });
    options = {
      cwd,
      workspaceMode: "task",
      config: ConfigSchema.parse({ permissions: { protectedPaths: ["protected.txt"] } }),
    };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const execute = (request: Parameters<typeof workbenchRequest>[1], files: string[] = []) =>
    workbenchRequest(options, request, async () => files, () => true, home);
  it("bounds range requests including seeks to the tail", () => {
    expect(byteRange("bytes=10-", 12)).toEqual({ start: 10, end: 11 });
    expect(byteRange("bytes=-2", 12)).toEqual({ start: 10, end: 11 });
    expect(byteRange("bytes=0-999", 12)).toEqual({ start: 0, end: 11 });
    for (const r of ["bytes=-0", "bytes=12-", "bytes=2-1", "bytes=0-5,8-9", "bytes=-"])
      expect(byteRange(r, 12)).toBeUndefined();
  });
  it("remembers only bounded project-specific display preferences and ignores corrupt state", async () => {
    const layout = { open: true, tab: "files" as const, width: 31, file: "src/test.ts" };
    await execute({ action: "layout", layout });
    expect(workbenchLayout(options, home)).toEqual(layout);
    expect(workbenchLayout({ ...options, cwd: join(home, "other") }, home)).toBeUndefined();
    expect(workbenchLayout({ ...options, workspaceMode: "chat" }, home)).toBeUndefined();
    writeFileSync(join(home, ".cobun", "workbench.json"), "{");
    expect(workbenchLayout(options, home)).toBeUndefined();
    expect(
      WorkbenchRequest.safeParse({ action: "layout", layout: { ...layout, width: 150 } }).success,
    ).toBe(false);
  });
  it("excludes hidden, protected and nested ignored files even when returned by completion", async () => {
    writeFileSync(join(options.cwd, ".gitignore"), "out/\n");
    writeFileSync(join(options.cwd, "src", ".gitignore"), "*.log\n!safe.log\n");
    const paths = [
      "src/a.ts",
      "src/safe.log",
      "src/private.log",
      "out/a.ts",
      "protected.txt",
      ".env",
      "id_rsa",
      "credentials.json",
      "cert.pem",
      "../outside",
      "/private/key",
      "src/../x",
    ];
    expect(await execute({ action: "list" }, paths)).toEqual({ files: paths.slice(0, 2) });
    for (const path of paths.slice(2)) await rejects(execute({ action: "preview", path }, paths));
  });
  it("rejects links, oversized or binary text, missing candidates and stale scopes", async () => {
    const other = join(home, "outside");
    writeFileSync(other, "private");
    if (process.platform !== "win32") symlinkSync(other, join(options.cwd, "shortcut"));
    linkSync(other, join(options.cwd, "linked"));
    writeFileSync(join(options.cwd, "big"), Buffer.alloc(524289, 65));
    writeFileSync(join(options.cwd, "big.png"), Buffer.alloc(524289, 65));
    writeFileSync(join(options.cwd, "binary"), Buffer.from([0, 1]));
    writeFileSync(join(options.cwd, "safe.txt"), "hello");
    const files = ["linked", "shortcut", "big", "big.png", "binary"];
    for (const path of [...files, "safe.txt"])
      await rejects(execute({ action: "export", path }, files));
    let active = true;
    await rejects(
      workbenchRequest(
        options,
        { action: "preview", path: "safe.txt" },
        async () => {
          active = false;
          return ["safe.txt"];
        },
        () => active,
        home,
      ),
      /Workspace changed/,
    );
    options.workspaceMode = "chat";
    await rejects(execute({ action: "list" }, files), /Task only/);
  });
  it("redacts text in exports and preserves raster bytes", async () => {
    writeFileSync(join(options.cwd, "readme.md"), "token=test-secret-value");
    const bytes = Buffer.from("89504e470d0a1a0a", "hex");
    writeFileSync(join(options.cwd, "image.png"), bytes);
    const files = ["image.png", "readme.md"];
    const result = await execute({ action: "export", path: "readme.md" }, files);
    expect(result.redacted).toBe(true);
    expect(result.text).not.toContain("test-secret-value");
    expect(await execute({ action: "preview", path: "image.png" }, files)).toEqual({
      mime: "image/png",
      base64: bytes.toString("base64"),
    });
  });
  it("changes priority only for a currently attached file and never admits shell commands", async () => {
    options.loop = { setContextFilePinned: (path, pinned) => path === "known" && pinned };
    expect(await execute({ action: "pin", path: "known", pinned: true })).toEqual({ ok: true });
    await rejects(execute({ action: "pin", path: "other", pinned: true }));
    expect(WorkbenchRequest.safeParse({ action: "open", cwd: options.cwd }).success).toBe(false);
  });
  it("identifies local media by content and preserves the bounded export", async () => {
    const examples = [
      ["track.mp3", "ID3\x04\0\0\0\0\0\0", "audio/mpeg"],
      ["track.wav", "RIFF\0\0\0\0WAVE", "audio/wav"],
      ["clip.webm", "\x1a\x45\xdf\xa3webm", "video/webm"],
      ["clip.mp4", "\0\0\0\x0cftypisom", "video/mp4"],
      ["clip.ogv", "OggS\0", "video/ogg"],
      ["cover.avif", "\0\0\0\x0cftypavif", "image/avif"],
      ["track.flac", "fLaC\0", "audio/flac"],
      ["track.m4a", "\0\0\0\x0cftypM4A ", "audio/mp4"],
    ];
    for (const [path, input, mime] of examples) {
      const data = Buffer.from(input, "latin1");
      writeFileSync(join(options.cwd, path), data);
      for (const action of ["preview", "export"] as const)
        expect(await execute({ action, path }, [path])).toEqual({
          mime,
          base64: data.toString("base64"),
        });
    }
    const path = "fake.mp4";
    writeFileSync(join(options.cwd, path), "secret=abcdefghijk");
    const got = await execute({ action: "preview", path }, [path]);
    expect(got.redacted).toBe(true);
    expect(got.base64).toBeUndefined();
    writeFileSync(join(options.cwd, path), Buffer.alloc(8 * 1024 * 1024 + 1));
    await rejects(execute({ action: "preview", path }, [path]));
  });
  it("keeps sparse coordinates, merges and numeric display separate from the raw sheet", async () => {
    const path = "format.xlsx";
    const parts = {
      "xl/styles.xml":
        '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><cellXfs><xf numFmtId="164"/><xf numFmtId="10"/><xf numFmtId="4"/><xf numFmtId="21"/></cellXfs></styleSheet>',
      "xl/worksheets/sheet1.xml":
        '<worksheet><row r="1"><c r="B1" t="inlineStr"><is><t>Report</t></is></c></row><row r="3"><c r="B3" s="0"><v>61</v></c><c r="C3" s="1"><v>0.125</v></c><c r="D3" s="2"><v>12345.6</v></c><c r="E3" s="3"><v>0.5</v></c><c r="F3" t="inlineStr" s="0"><is><t>61</t></is></c></row><mergeCells><mergeCell ref="B1:D1"/><mergeCell ref="B1:XFD999999"/></mergeCells></worksheet>',
    };
    writeFileSync(join(options.cwd, path), officeZip(parts));
    const preview = await execute({ action: "preview", path }, [path]);
    expect(preview.pages).toEqual(["\tReport\n\n\t61\t0.125\t12345.6\t0.5\t61\n"]);
    const layout = preview.layouts?.[0];
    expect(layout?.merges).toEqual([[0, 1, 1, 3]]);
    expect(layout?.cells?.map(([r, c, s]) => [r, c, s.display])).toEqual([
      [2, 1, "1900-03-01"],
      [2, 2, "12.50%"],
      [2, 3, "12,345.60"],
      [2, 4, "12:00:00"],
      [2, 5, undefined],
    ]);
    const exported = await execute({ action: "export", path }, [path]);
    expect(exported.text).toBe(preview.pages?.[0]);
    writeFileSync(
      join(options.cwd, path),
      officeZip({ ...parts, "xl/workbook.xml": '<workbook><workbookPr date1904="1"/></workbook>' }),
    );
    const mac = await execute({ action: "preview", path }, [path]);
    expect(mac.layouts?.[0]?.cells?.[0][2].display).toBe("1904-03-02");
  });
  it("reads only Office text, shared strings and cached values with bounded output", async () => {
    const preview = (path: string, parts: Record<string, string>) => {
      writeFileSync(join(options.cwd, path), officeZip(parts));
      return execute({ action: "preview", path }, [path]);
    };
    const word = await preview("notes.docx", {
      "word/document.xml": "<w:p><w:t>token=</w:t><w:t>hidden-123456789</w:t></w:p>",
      "word/settings.xml": "<w:t>skip</w:t>",
    });
    expect(word.redacted).toBe(true);
    expect(word.layouts).toBeUndefined();
    const styled = await preview("title.docx", {
      "word/document.xml":
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:b/><w:t>Title</w:t></w:r></w:p>',
    });
    expect(styled.layouts?.[0]?.shapes[0].blocks[0].heading).toBe(1);
    expect(styled.layouts?.[0]?.shapes[0].blocks[0].runs[0].bold).toBe(true);
    const formatted = await preview("styled.xlsx", {
      "xl/styles.xml":
        '<styleSheet><fonts><font><b/></font></fonts><cellXfs><xf fontId="0"/></cellXfs></styleSheet>',
      "xl/worksheets/sheet1.xml": '<row><c r="A1" s="0"><v>12</v></c></row>',
    });
    expect(formatted.layouts?.[0]?.cells?.[0]).toEqual([0, 0, { bold: true }]);
    expect(JSON.stringify(word)).not.toContain("hidden-");
    expect(JSON.stringify(word)).not.toContain("skip");
    const book = await preview("table.xlsx", {
      "xl/worksheets/sheet1.xml":
        '<row><c r="A1" t="s"><v>0</v></c><c r="C1"><f>2+2</f><v>4</v></c></row>',
      "xl/sharedStrings.xml": "<sst><si><t>数量</t></si></sst>",
    });
    expect(book.pages).toEqual(["数量\t\t4\n"]);
    const slides = await preview("view.pptx", {
      "ppt/slides/slide10.xml": "<a:t>last</a:t>",
      "ppt/slides/slide2.xml": "<a:t>first</a:t>",
    });
    expect(slides.pages).toEqual(["first", "last"]);
    const ordered = await preview("order.xlsx", {
      "xl/workbook.xml":
        '<sheets><sheet name="南区" r:id="idB"/><sheet name="北区" r:id="idA"/></sheets>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="idA" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="idB" Target="worksheets/sheet2.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml": "<row><c><v>1</v></c></row>",
      "xl/worksheets/sheet2.xml": "<row><c><v>2</v></c></row>",
    });
    expect(ordered.labels).toEqual(["南区", "北区"]);
    expect(ordered.pages).toEqual(["2\n", "1\n"]);
    const reordered = await preview("ordered.pptx", {
      "ppt/presentation.xml": '<p:sldIdLst><p:sldId r:id="s2"/><p:sldId r:id="s1"/></p:sldIdLst>',
      "ppt/_rels/presentation.xml.rels":
        '<Relationships><Relationship Id="s1" Target="slides/slide1.xml"/><Relationship Id="s2" Target="slides/slide2.xml"/></Relationships>',
      "ppt/slides/slide1.xml": "<a:t>one</a:t>",
      "ppt/slides/slide2.xml": "<a:t>two</a:t>",
    });
    expect(reordered.pages).toEqual(["two", "one"]);
    const odt = await preview("text.odt", { "content.xml": "<text:p>a &amp; b</text:p>" });
    expect(odt.pages).toEqual(["a & b\n"]);
    await rejects(preview("body.docx", { "word/document.xml": "<!DOCTYPE doc><w:t>bad</w:t>" }));
    await rejects(
      preview("body.docx", { "word/document.xml": "<w:t>" + "x".repeat(524289) + "</w:t>" }),
    );
    await rejects(preview("body.docx", { "word/document.xml": "x".repeat(4194305) }));
  });
});

// Minimal ZIP fixtures keep tests independent of external office applications.
function officeZip(parts: Record<string, string>) {
  const records: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(parts)) {
    const name = Buffer.from(path);
    const bytes = Buffer.from(text);
    const compressed = deflateRawSync(bytes);
    const record = Buffer.alloc(30);
    record.writeUInt32LE(0x04034b50);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(8, 8);
    record.writeUInt32LE(crc32(bytes), 14);
    record.writeUInt32LE(compressed.length, 18);
    record.writeUInt32LE(bytes.length, 22);
    record.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50);
    record.copy(header, 6, 4);
    header.writeUInt32LE(offset, 42);
    directory.push(header, name);
    records.push(record, name, compressed);
    offset += record.length + name.length + compressed.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, index, end]);
}
