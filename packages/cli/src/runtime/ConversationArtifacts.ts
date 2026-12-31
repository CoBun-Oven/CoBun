import { pageMount } from "./ConversationOutputTransfer.js";
import { documentResources } from "@cobun-oven/tools";
import { summarizeWebUiReview } from "./webui/WebUiReview.js";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, sep, posix } from "node:path";
import { importedOutputs, type SessionStore } from "@cobun-oven/session";
import { compileProtectedPaths, redactSecrets } from "@cobun-oven/shared";
import { allowedFiles, workbenchPathSchema } from "./WorkspaceFileAccess.js";
import { chatMediaRoot } from "./GeneratedMedia.js";

const MAX_ARTIFACT_FILES = 50;
const MAX_SINGLE_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_COPY_BYTES = 64 * 1024 * 1024;
const MAX_COLLISION_ATTEMPTS = 99;

export interface SessionMoveArtifactListOptions {
  store: Pick<SessionStore, "getSession" | "getToolCalls" | "getFileChanges" | "getEvents">;
  sessionId: string;
  cwd: string;
  workspaceMode: "chat" | "task";
  confirmed?: readonly string[];
  checkpoints?: readonly { toolCallId: string; files: string[] }[];
  protectedPaths?: string[];
}

export interface SessionMoveArtifactCopyOptions {
  sourceRoot: string;
  destinationRoot: string;
  relativePaths: string[];
  versions?: ReadonlyMap<string, string>;
  linked?: ReadonlySet<string>;
  protectedPaths?: string[];
}

export interface CopiedMoveArtifact {
  from: string;
  to: string;
}

export interface SessionMoveArtifactCopyResult {
  copied: CopiedMoveArtifact[];
  skipped: number;
  rollback: () => Promise<void>;
}

function normalizeRelativeArtifactPath(raw: string): string | undefined {
  const path = raw.split(sep).join("/").replace(/^\.\//, "");
  return path.length <= 512 && workbenchPathSchema.safeParse(path).success ? path : undefined;
}

function isContainedPath(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return Boolean(rel) && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Resolve the canonical directory that holds a session's deliverable files. */
export async function resolveSessionArtifactRoot(
  cwd: string,
  sessionId: string,
  workspaceMode: "chat" | "task",
): Promise<string | undefined> {
  try {
    if (workspaceMode === "chat") {
      return await chatMediaRoot(cwd, sessionId, false);
    }
    return await realpath(cwd);
  } catch (error) {
    if (workspaceMode === "chat" && (error as NodeJS.ErrnoException).code === "ENOENT")
      return undefined;
    throw error;
  }
}

function version(info: BigIntStats): string {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

async function sourceInfo(root: string, path: string) {
  const full = join(root, path);
  if (!isContainedPath(root, full)) return;
  try {
    if (await realpath(full) !== full) return;
    const info = await lstat(full, { bigint: true });
    if (info.isFile() && info.nlink === 1n) return info;
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  }
}

function relativeResource(owner: string, reference: string, mount: string) {
  try {
    const raw = decodeURIComponent(reference.split(/[?#]/, 1)[0]!);
    if (!raw || raw.includes("\\") || raw.startsWith("//")) return;
    const path = raw.startsWith("/") ? mount + raw.slice(1) : posix.join(posix.dirname(owner), raw);
    if (!path.startsWith(mount)) return;
    if (
      !/\.(?:html?|css|js|mjs|png|jpe?g|webp|gif|ico|avif|svg|woff2?|ttf|otf|mp[34]|webm|ogg|wav|m4a|mov|wasm|vtt)$/i
        .test(path)
    ) return;
    return normalizeRelativeArtifactPath(path);
  } catch {
    return;
  }
}

/** Bind the user's selection to the exact source files and their observed versions. */
export async function inspectSessionMoveArtifacts(options: SessionMoveArtifactListOptions) {
  const { store, sessionId, workspaceMode } = options;
  const session = store.getSession(sessionId);
  const root = session && !session.archivedAt
    ? await resolveSessionArtifactRoot(options.cwd, sessionId, workspaceMode)
    : undefined;
  const versions = new Map<string, string>();
  let limited = false;
  const linked = new Set<string>();
  const prior = workspaceMode === "task" && root ? importedOutputs(store.getEvents(sessionId)) : [];
  const changes = workspaceMode === "task" && root
    ? store.getFileChanges(sessionId).map(change => ({
      ...change,
      path: isAbsolute(change.path)
        ? relative(options.cwd, change.path).split(sep).join("/")
        : change.path,
    }))
    : [];
  const { outputs } = summarizeWebUiReview({
    fileChanges: changes,
    toolCalls: root ? store.getToolCalls(sessionId) : [],
    checkpoints: options.checkpoints,
    importedOutputs: prior,
  }, options.confirmed);
  if (root) {
    const blocked = compileProtectedPaths(options.protectedPaths ?? []);
    const candidates = new Set<string>();
    const collect = (raw: string) => {
      const path = normalizeRelativeArtifactPath(raw);
      if (path && !blocked(path) && redactSecrets(path) === path) candidates.add(path);
    };
    for (const item of [...outputs.media, ...outputs.files]) collect(item.path);
    for (const item of prior) if (item.kind === "resource") collect(item.path);
    // Keep non-previewable edits beyond the UI's activity window, but never resurrect deletions.
    const seen = new Set<string>();
    for (const change of changes.reverse()) {
      if (seen.has(change.path)) continue;
      seen.add(change.path);
      if (!/^(?:deleted file mode |\+\+\+ \/dev\/null(?:\s|$))/m.test(change.diff.slice(0, 1024)))
        collect(change.path);
    }
    let total = 0;
    let scanBytes = 0;
    const queue = await allowedFiles(root, [...candidates]);
    for (const path of queue) {
      const info = await sourceInfo(root, path);
      if (!info) continue;
      if (versions.size >= MAX_ARTIFACT_FILES) {
        limited = true;
        break;
      }
      if (info.size > MAX_SINGLE_FILE_BYTES || total + Number(info.size) > MAX_TOTAL_COPY_BYTES) {
        limited = true;
        continue;
      }
      total += Number(info.size);
      versions.set(path, version(info));
      if (workspaceMode === "task" && /\.(?:html?|css)$/i.test(path)) {
        scanBytes += Number(info.size);
        if (info.size > 1024 * 1024 || scanBytes > 4 * 1024 * 1024) {
          limited = true;
          continue;
        }
        const source = await readArtifact(join(root, path), info);
        const extras: string[] = [];
        const mount = pageMount(prior, path);
        for (const ref of documentResources(source.toString("utf8"), /\.css$/i.test(path))) {
          const local = relativeResource(path, ref, mount);
          if (!local || local === path || blocked(local)) continue;
          linked.add(path);
          linked.add(local);
          if (candidates.has(local)) continue;
          collect(local);
          if (candidates.has(local)) extras.push(local);
        }
        queue.push(...await allowedFiles(root, extras));
      }
    }
  }
  for (const path of linked) if (!versions.has(path)) linked.delete(path);
  const revision = createHash("sha256").update(JSON.stringify([sessionId, root, [...versions]]))
    .digest("hex");
  return { root, files: [...versions.keys()], versions, revision, limited, outputs, linked };
}

/** Only remove files created by this attempt that have not been edited or replaced. */
function copyJournal() {
  const created: Array<{ path: string; info: BigIntStats }> = [];
  return {
    record(path: string, info: BigIntStats) {
      created.push({ path, info });
    },
    async rollback() {
      for (const { path, info } of created.splice(0).reverse()) {
        try {
          if (await realpath(path) !== path) continue;
          const now = await lstat(path, { bigint: true });
          if (now.dev !== info.dev || now.ino !== info.ino) continue;
          if (info.isDirectory() && now.isDirectory()) await rmdir(path);
          else if (now.isFile() && version(now) === version(info)) await unlink(path);
        } catch {
          // Never recurse into a non-empty folder or remove a replacement.
        }
      }
    },
  };
}

async function ensureContainedDirectory(
  destRoot: string,
  relDir: string,
  journal: ReturnType<typeof copyJournal>,
): Promise<string | undefined> {
  if (!relDir || relDir === ".") return destRoot;
  let current = destRoot;
  for (const segment of relDir.split("/")) {
    if (!segment || segment === "." || segment === "..") return undefined;
    const next = join(current, segment);
    try {
      const info = await lstat(next);
      if (!info.isDirectory() || info.isSymbolicLink()) return undefined;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
      await mkdir(next, { mode: 0o755 });
      journal.record(next, await lstat(next, { bigint: true }));
    }
    const resolved = await realpath(next);
    if (resolved !== next || !isContainedPath(destRoot, resolved)) return undefined;
    current = next;
  }
  return current;
}

function buildCollisionCandidate(relPath: string, attempt: number): string {
  if (attempt === 0) return relPath;
  const dir = dirname(relPath);
  const base = relPath.slice(relPath.lastIndexOf("/") + 1);
  const ext = extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  const renamed = `${stem} (${attempt})${ext}`;
  return dir === "." ? renamed : `${dir}/${renamed}`;
}

// Keep relative HTML, CSS and script references intact when one destination name is occupied.
async function bundleFolder(
  root: string,
  paths: string[],
  blocked: (path: string) => boolean,
  journal: ReturnType<typeof copyJournal>,
) {
  if (paths.length < 2 || !paths.some(path => /\.html?$/i.test(path))) return "";
  for (const path of paths) {
    if (!normalizeRelativeArtifactPath(path) || blocked(path)) continue;
    try {
      let target = root;
      for (const part of path.split("/")) {
        target = join(target, part);
        const entry = await lstat(target);
        if (!entry.isDirectory() || entry.isSymbolicLink()) break;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (let attempt = 0; attempt <= MAX_COLLISION_ATTEMPTS; attempt++) {
      const folder = attempt ? "CoBun files (" + attempt + ")" : "CoBun files";
      if (blocked(folder)) continue;
      const target = join(root, folder);
      try {
        await mkdir(target, { mode: 0o700 });
        journal.record(target, await lstat(target, { bigint: true }));
        return folder;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    throw Error("No available folder for the copied page.");
  }
  return "";
}

/**
 * Safely copy verified session deliverables from sourceRoot into destinationRoot.
 * Never overwrites existing files in destinationRoot and never mutates sourceRoot.
 */
export async function copySessionMoveArtifacts(
  options: SessionMoveArtifactCopyOptions,
): Promise<SessionMoveArtifactCopyResult> {
  const sourceRoot = await realpath(options.sourceRoot);
  const destRoot = await realpath(options.destinationRoot);
  const journal = copyJournal();
  const rollback = journal.rollback;
  if (sourceRoot === destRoot)
    return { copied: [], skipped: options.relativePaths.length, rollback };
  const isProtected = compileProtectedPaths(options.protectedPaths ?? []);
  const copied: CopiedMoveArtifact[] = [];
  let skipped = 0;
  let totalBytes = 0;
  const eligible = new Set(
    await allowedFiles(sourceRoot, options.relativePaths.filter(path => !isProtected(path))),
  );
  const linked = [...eligible].filter(path => options.linked?.has(path));
  const bundle = await bundleFolder(destRoot, linked, isProtected, journal);
  const seen = new Set<string>();

  for (const rawPath of options.relativePaths) {
    const relPath = normalizeRelativeArtifactPath(rawPath);
    if (!relPath || !eligible.has(relPath) || copied.length >= MAX_ARTIFACT_FILES) {
      skipped++;
      continue;
    }
    if (seen.has(relPath)) continue;
    seen.add(relPath);
    try {
      const info = await sourceInfo(sourceRoot, relPath);
      if (
        !info || info.size > MAX_SINGLE_FILE_BYTES
        || totalBytes + Number(info.size) > MAX_TOTAL_COPY_BYTES
        || (options.versions && options.versions.get(relPath) !== version(info))
      ) {
        skipped++;
        continue;
      }
      const content = await readArtifact(join(sourceRoot, relPath), info);
      const keepNames = linked.length > 1 && linked.includes(relPath);
      const targetPath = bundle && keepNames ? bundle + "/" + relPath : relPath;
      if (isProtected(targetPath)) {
        skipped++;
        continue;
      }
      const relDir = dirname(targetPath).split(sep).join("/");
      const targetDir = await ensureContainedDirectory(destRoot, relDir, journal);
      if (!targetDir) {
        skipped++;
        continue;
      }
      const target = await writeArtifact(
        destRoot,
        targetPath,
        content,
        isProtected,
        journal,
        keepNames,
      );
      if (!target) {
        skipped++;
        continue;
      }
      totalBytes += content.length;
      copied.push({ from: relPath, to: target });
    } catch {
      skipped++;
    }
  }
  return { copied, skipped, rollback };
}

async function readArtifact(path: string, info: BigIntStats) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const unchanged = async () =>
      version(await file.stat({ bigint: true })) === version(info) && await realpath(path) === path;
    if (!await unchanged()) throw Error("Source changed");
    const content = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < content.length) {
      const { bytesRead } = await file.read(content, offset, content.length - offset, offset);
      if (!bytesRead) throw Error("Incomplete file");
      offset += bytesRead;
    }
    if (!await unchanged()) throw Error("Source changed");
    return content;
  } finally {
    await file.close();
  }
}

async function writeArtifact(
  root: string,
  path: string,
  content: Buffer,
  blocked: (path: string) => boolean,
  journal: ReturnType<typeof copyJournal>,
  keepNames: boolean,
) {
  for (let attempt = 0; attempt <= (keepNames ? 0 : MAX_COLLISION_ATTEMPTS); attempt++) {
    const candidate = buildCollisionCandidate(path, attempt);
    if (blocked(candidate) || !workbenchPathSchema.safeParse(candidate).success) continue;
    const full = join(root, candidate);
    if (!isContainedPath(root, full) || await realpath(dirname(full)) !== dirname(full)) return;
    // A destination ignore rule would make the copy inaccessible to its own reply.
    if (!(await allowedFiles(root, [candidate])).length) return;
    let file;
    try {
      file = await open(
        full,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    try {
      if (await realpath(full) !== full) throw Error("Destination changed");
      await file.writeFile(content);
      const info = await file.stat({ bigint: true });
      if (
        info.nlink !== 1n || info.size !== BigInt(content.length)
        || version(await lstat(full, { bigint: true })) !== version(info)
      ) throw Error("Destination changed");
      journal.record(full, info);
      return candidate;
    } catch (error) {
      const partial = copyJournal();
      partial.record(full, await file.stat({ bigint: true }));
      await partial.rollback();
      throw error;
    } finally {
      await file.close();
    }
  }
}
