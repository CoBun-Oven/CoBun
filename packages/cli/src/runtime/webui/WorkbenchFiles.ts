import { generatedMedia, chatMediaRoot } from "../GeneratedMedia.js";
import type { WorkbenchStreams } from "./WorkbenchStreams.js";
import { officePreview } from "./WorkbenchOffice.js";
import { workbenchMediaType } from "./WorkbenchMedia.js";
import { VerificationWorkspace } from "@cobun-oven/core";
import { AgentRunStore, agentRunRevision } from "@cobun-oven/session";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { constants } from "node:fs";
import { lstat, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { promisify } from "node:util";
import ignoreModule from "ignore";
import { z } from "zod";
import {
  compileProtectedPaths,
  readBoundedRegularFile,
  redactSecrets,
  replacePrivateFileAtomically,
  retryLocalStateWrite,
  withLocalStateWrite,
} from "@cobun-oven/shared";
import { workbenchPathSchema as pathSchema } from "./WebUiRequestSchemas.js";
import type { WebUiOptions } from "./WebUiContracts.js";

const ignore = ignoreModule.default;
const run = promisify(execFile);
const layout = z.object({
  tab: z.enum(["run", "files", "context", "changes", "terminal", "artifacts", "browser"]),
  open: z.boolean(),
  width: z.number().min(15).max(90).optional(),
  file: pathSchema.optional(),
}).strict();
export const WorkbenchRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("layout"), layout }).strict(),
  z.object({ action: z.literal("pin"), path: pathSchema, pinned: z.boolean() }).strict(),
  z.strictObject({
    action: z.literal("candidate"),
    runId: z.string().regex(/^run_[a-z0-9-]{1,124}$/),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({ action: z.literal("list"), refresh: z.boolean().optional() }).strict(),
  z.object({ action: z.enum(["preview", "reveal", "export"]), path: pathSchema }).strict(),
]);
const prefs = z.array(z.tuple([z.string().regex(/^[a-f0-9]{64}$/), layout])).max(256);
const prefPath = (home: string) => join(home, ".cobun", "workbench.json");
function readLayouts(home: string) {
  try {
    return new Map(
      prefs.parse(JSON.parse(readBoundedRegularFile(prefPath(home), 2_000_000) || "[]")),
    );
  } catch {
    return new Map<string, z.infer<typeof layout>>();
  }
}
function projectKey(options: Pick<WebUiOptions, "workspaceMode" | "cwd">) {
  return createHash("sha256").update(
    options.workspaceMode === "chat" ? "chat" : "task:" + options.cwd,
  ).digest("hex");
}
/** Restore display state without automatically attaching files or starting processes. */
export function workbenchLayout(
  options: Pick<WebUiOptions, "workspaceMode" | "cwd">,
  home = homedir(),
) {
  return readLayouts(home).get(projectKey(options));
}
async function storeLayout(options: WebUiOptions, value: z.infer<typeof layout>, home: string) {
  await retryLocalStateWrite(() => withLocalStateWrite(home, () => {
    const items = readLayouts(home);
    const key = projectKey(options);
    items.delete(key);
    items.set(key, value);
    replacePrivateFileAtomically(prefPath(home), JSON.stringify([...items].slice(-256)));
  }));
}

/** Validate the opened descriptor against the canonical location, including all parents. */
const textLimit = 512 * 1024;

async function openLocal(root: string, path: string, limit = Number.MAX_SAFE_INTEGER) {
  const full = join(root, path);
  if (await realpath(full) !== full) throw Error("Unsafe path");
  const before = await lstat(full);
  if (!before.isFile() || before.size > limit || before.nlink !== 1) throw Error("Invalid file");
  const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.nlink !== 1
      || stat.size > limit || await realpath(full) !== full
    ) throw Error("Changed path");
    return { file, stat };
  } catch (error) {
    await file.close();
    throw error;
  }
}
async function readLocal(root: string, path: string, limit: number) {
  const { file, stat } = await openLocal(root, path, limit);
  try {
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw Error("Short read");
      offset += bytesRead;
    }
    return data;
  } finally {
    await file.close();
  }
}
async function allowedFiles(root: string, paths: string[]) {
  const rules = new Map<string, ReturnType<typeof ignore>>();
  const result: string[] = [];
  for (const path of paths) {
    if (!pathSchema.safeParse(path).success) continue;
    let base = "";
    let blocked = false;
    const parts = path.split("/");
    for (const part of parts) {
      let matcher = rules.get(base);
      if (!matcher) {
        matcher = ignore();
        try {
          const rule = base + ".gitignore";
          await lstat(join(root, rule));
          matcher.add((await readLocal(root, rule, 128 * 1024)).toString());
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") matcher.add("*");
        }
        rules.set(base, matcher);
      }
      if (matcher.ignores(path.slice(base.length))) {
        blocked = true;
        break;
      }
      base += part + "/";
    }
    if (!blocked) result.push(path);
  }
  return result;
}
async function rasterPreview(data: Buffer, extension: string) {
  const dir = await mkdtemp(join(tmpdir(), "cobun-preview-"));
  try {
    const source = join(dir, "source." + extension);
    const output = join(dir, "page.png");
    await writeFile(source, data, { mode: 0o600 });
    await run("/usr/bin/sips", ["-s", "format", "png", "-Z", "1400", source, "--out", output], {
      timeout: 8000,
      windowsHide: true,
    });
    return (await readFile(output)).toString("base64");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Compare only readable candidate files against their sealed Git blob. Never send
// an unrelated path, ignored file, or the unfiltered workspace diff to the client.
async function localChanges(root: string, changes: { file: string; patch: string | null }[]) {
  const allowed = new Set(await allowedFiles(root, changes.map(change => change.file)));
  const result: { file: string; text: string | null }[] = [];
  let remaining = textLimit;
  for (const { file, patch } of changes) {
    if (!patch || !allowed.has(file)) continue;
    const hash = /^index ([\da-f]{40}|[\da-f]{64})\.\./m.exec(patch)?.[1];
    if (!hash) continue;
    try {
      const data = await readLocal(root, file, textLimit);
      const matches = (bytes: Buffer) =>
        createHash(hash.length === 40 ? "sha1" : "sha256")
          .update("blob " + bytes.length + "\0").update(bytes).digest("hex") === hash;
      if (matches(data)) continue;
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
      if (text.includes("\r\n") && matches(Buffer.from(text.replaceAll("\r\n", "\n")))) continue;
      if (data.length > remaining || text.includes("\0") || redactSecrets(text) !== text)
        throw Error("Local content unavailable");
      remaining -= data.length;
      result.push({ file, text });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && /^0+$/.test(hash)) continue;
      result.push({ file, text: null });
    }
  }
  return result;
}

/** File reads are restricted to the current Task checkout's completion candidates. */
export async function workbenchRequest(
  options: WebUiOptions,
  request: z.infer<typeof WorkbenchRequest>,
  candidates: () => Promise<string[] | undefined>,
  current: () => boolean,
  home = homedir(),
  streams?: WorkbenchStreams,
) {
  const input = WorkbenchRequest.parse(request);
  if (!current()) throw Error("Workspace changed");
  if (input.action === "layout") {
    await storeLayout(options, input.layout, home);
    return { ok: true };
  }
  const chat = options.workspaceMode === "chat";
  const sessionId = options.loop?.getSessionId?.();
  if (chat) {
    if (!sessionId || (input.action !== "preview" && input.action !== "export"))
      throw Error("Task only");
  } else if (options.workspaceMode !== "task") throw Error("Task only");
  const active = current;
  current = () => active() && options.loop?.getSessionId?.() === sessionId;
  if (input.action === "pin") {
    if (!options.loop?.setContextFilePinned?.(input.path, input.pinned))
      throw Error("File not attached");
    return { ok: true };
  }
  const root = chat ? await chatMediaRoot(options.cwd, sessionId!) : await realpath(options.cwd);
  if (root === dirname(root) || root === resolve(home) || root === await realpath(homedir()))
    throw Error("Select a project");
  if (input.action === "candidate") {
    const run = new AgentRunStore(root).getRun(input.runId);
    const owner = options.loop?.getSessionId?.();
    if (
      !current() || !owner || !run?.handoff?.preview || run.source?.sessionId !== owner
      || !["failed", "aborted"].includes(run.status) || agentRunRevision(run) !== input.revision
    )
      throw Error("Stale review");
    const blocked = compileProtectedPaths(options.config.permissions.protectedPaths);
    const { changes } = new WorktreeManager(root).previewIntegration(run.handoff);
    if (changes.some(c => !pathSchema.safeParse(c.file).success || blocked(c.file)))
      throw Error("Unavailable review");
    const expected = run.handoff.workspaceDigest;
    const snapshot = expected ? await new VerificationWorkspace().capture(root, []) : undefined;
    if (snapshot && "error" in snapshot) throw Error("Cannot check the current project");
    const changed = snapshot && expected !== snapshot.digest;
    const local = changed ? await localChanges(root, changes) : undefined;
    if (!current() || options.loop?.getSessionId?.() !== owner) throw Error("Workspace changed");
    return { changes, checkedFiles: run.checkedFiles, local };
  }
  const files = chat
    ? options.loop?.getSessionReview?.().toolCalls?.flatMap(tool => {
      const result = generatedMedia(tool);
      return result ? [result.media] : [];
    })
    : await candidates();
  if (!files || !current()) throw Error("Workspace changed");
  const blocked = compileProtectedPaths(options.config.permissions.protectedPaths);
  if (input.action === "list")
    return { files: await allowedFiles(root, files.filter(path => !blocked(path))) };
  const path = input.path;
  if (blocked(path) || !files.includes(path) || !(await allowedFiles(root, [path])).length)
    throw Error("Unavailable");
  if (input.action === "reveal") {
    if (process.platform !== "darwin") throw Error("Finder unavailable");
    await (await openLocal(root, path)).file.close();
    if (!current()) throw Error("Workspace changed");
    await run("/usr/bin/open", ["-R", join(root, path)], { timeout: 5000, windowsHide: true });
    return { ok: true };
  }
  if (
    streams
    && /\.(?:png|jpe?g|webp|pdf|wav|mp3|m4a|aac|flac|ogg|oga|ogv|opus|web[ma]|mp4|m4v|mov)$/i.test(
      path,
    )
  ) {
    const { file, stat } = await openLocal(root, path);
    try {
      const header = Buffer.alloc(Math.min(stat.size, 4096));
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      const mime = workbenchMediaType(header.subarray(0, bytesRead), path);
      if (!current()) throw Error("Workspace changed");
      if (
        (["image/png", "image/jpeg", "image/webp"].includes(mime)
          && /\.(?:png|jpe?g|webp)$/i.test(path))
        || mime.startsWith("audio/") || mime.startsWith("video/")
        || (mime === "application/pdf" && /\.pdf$/i.test(path))
      ) {
        const streamUrl = streams.grant({
          stat,
          mime,
          current,
          download: input.action === "export",
          open: async () => {
            if (
              !current() || compileProtectedPaths(options.config.permissions.protectedPaths)(path)
              || !(await allowedFiles(root, [path])).length
            ) throw Error("Unavailable");
            return openLocal(root, path);
          },
        });
        return { mime, streamUrl };
      }
    } finally {
      await file.close();
    }
  }
  if (chat) throw Error("Invalid generated media");
  const data = await readLocal(
    root,
    path,
    /\.(?:docx|xlsx|pptx|odt|odp|ods|png|apng|gif|jpe?g|webp|bmp|ico|avif|heic|heif|tiff?|pdf|wav|mp3|m4a|aac|flac|ogg|oga|ogv|opus|web[ma]|mp4|m4v|mov)$/i
        .test(path)
      ? 8 * 1024 * 1024
      : textLimit,
  );
  if (!current()) throw Error("Workspace changed");
  if (/\.(?:docx|pptx|xlsx|odt|odp|ods)$/i.test(path)) {
    const { kind, pages, labels, layouts } = await officePreview(data, path);
    if (!current()) throw Error("Workspace changed");
    const safe = pages.map(maskText);
    const maskedLabels = labels.map(maskText);
    const redacted = safe.some((text, i) => text !== pages[i])
      || maskedLabels.some((text, i) => text !== labels[i]);
    return input.action === "export"
      ? { text: safe.join("\n\n"), redacted }
      : {
        kind,
        pages: safe,
        labels: maskedLabels,
        redacted,
        layouts: redacted ? undefined : layouts,
      };
  }
  const mime = workbenchMediaType(data, path);
  if (input.action === "preview" && process.platform === "darwin") {
    if (mime === "image/heif" || mime === "image/tiff") {
      const base64 = await rasterPreview(
        data,
        mime === "image/tiff" ? "tiff" : "heic",
      );
      if (!current()) throw Error("Workspace changed");
      return { mime: "image/png", base64 };
    }
  }
  if (mime === "application/pdf" && input.action === "preview") return { mime, unavailable: true };
  if (mime) return { mime, base64: data.toString("base64") };
  if (data.length > textLimit) throw Error("Invalid file");
  if (data.includes(0)) throw Error("Binary file");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  const safe = maskText(text);
  return { text: safe, redacted: safe !== text };
}

function maskText(text: string) {
  // Configuration files can also use lowercase, quoted keys.
  return redactSecrets(text).replace(
    /(^|[\s{,])(["']?(?:api[_-]?key|access[_-]?token|token|password|secret)["']?[ \t]*[:=][ \t]*)(["']?)[\w.~+/-]{8,}={0,2}\3(?=[,}\s]|$)/gim,
    "$1$2$3***REDACTED***$3",
  );
}
