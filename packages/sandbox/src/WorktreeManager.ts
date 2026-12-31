import { dataPath, redactSecrets, readBoundedRegularFileBuffer } from "@cobun-oven/shared";
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { generateId, HIDDEN_CHILD_PROCESS_OPTIONS, resolveSafePath } from "@cobun-oven/shared";

const SUBAGENT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const WORKTREE_BRANCH_PATTERN = /^cobun-wt-[a-zA-Z0-9_-]+$/;
const SENSITIVE_SNAPSHOT_DIRECTORIES = new Set([
  ".aws",
  ".azure",
  ".docker",
  ".gem",
  ".gnupg",
  ".kube",
  ".ssh",
  ".terraform.d",
]);
const SENSITIVE_SNAPSHOT_NAMES = new Set([
  ".git-credentials",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".sentryclirc",
  "_netrc",
  "client_secret.json",
  "credentials.json",
  "credentials.tfrc.json",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_rsa",
]);

export interface WorktreeSession {
  path: string;
  branchName: string;
  /** Commit from which this managed branch was created. */
  baseCommit?: string;
  /** Original checkout, including detached HEAD, at creation time. */
  destinationRef?: string;
  /** Optional committed snapshot of the user's dirty workspace. */
  baselineCommit?: string;
}

export interface CreateWorktreeOptions {
  snapshotWorkingTree?: boolean;
  /** Immutable Git object for an isolated writer. Never re-snapshot the user's current files. */
  baseCommit?: string;
}

export interface WorktreeMergeResult {
  success: boolean;
  conflictFiles?: string[];
  error?: string;
  preserved?: boolean;
}

export interface WorktreeIntegrationResult extends WorktreeMergeResult {
  integratedCount?: number;
}

export class WorktreeManager {
  private readonly worktreeRoot: string;
  private readonly pinnedWriters = new WeakMap<WorktreeSession, string>();

  constructor(private cwd: string) {
    this.worktreeRoot = dataPath(cwd, "worktrees");
  }

  public isGitRepo(): boolean {
    try {
      return this.git(["rev-parse", "--is-inside-work-tree"]).trim() === "true";
    } catch {
      return false;
    }
  }

  /** Comparisons snapshot the whole Git tree. Never widen a nested project to its parent. */
  public hasComparisonBaseline(): boolean {
    try {
      const root = this.git(["rev-parse", "--show-toplevel", "--verify", "HEAD^{commit}"]).trim()
        .split(/\r?\n/);
      return root.length === 2
        && fs.realpathSync.native(root[0]) === fs.realpathSync.native(this.cwd)
        && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(root[1]);
    } catch {
      return false;
    }
  }

  public createWorktree(
    subagentId: string,
    options: CreateWorktreeOptions = {},
  ): WorktreeSession {
    if (!this.isGitRepo()) {
      throw new Error(
        "Cannot create git worktree: directory is not a git repository.",
      );
    }
    if (!SUBAGENT_ID_PATTERN.test(subagentId)) {
      throw new Error(`Invalid subagent id: ${subagentId}`);
    }

    const branchName = `cobun-wt-${subagentId}-${generateId().slice(0, 8)}`;
    this.assertManagedRoot();
    fs.mkdirSync(this.worktreeRoot, { recursive: true });
    this.assertManagedRoot();
    const worktreePath = resolveSafePath(this.worktreeRoot, subagentId);

    if (fs.existsSync(worktreePath))
      throw new Error("Managed worktree already exists. Preserve it for recovery.");
    if (
      options.baseCommit !== undefined && (options.snapshotWorkingTree
        || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(options.baseCommit))
    )
      throw Error("Expected a pinned commit without a second workspace snapshot.");
    const destinationRef = this.git(["rev-parse", "--symbolic-full-name", "HEAD"]).trim();
    const baseCommit = options.baseCommit ?? this.git(["rev-parse", "HEAD"]).trim();
    this.git(["worktree", "add", "-b", branchName, worktreePath, baseCommit]);
    const session: WorktreeSession = {
      path: worktreePath,
      branchName,
      destinationRef,
      baseCommit,
    };
    if (options.snapshotWorkingTree) {
      try {
        session.baselineCommit = this.snapshotWorkingTree(worktreePath);
      } catch (error: unknown) {
        try {
          this.discardWorktree(session);
        } catch {
          // Preserve the snapshot error; cleanup is best effort.
        }
        throw new Error(
          `Failed to snapshot the current workspace: ${toErrorMessage(error)}`,
        );
      }
    }
    return session;
  }

  /** Persist only a managed identifier and Git identity, never an absolute path. */
  public identifyWorkspace(cwd: string) {
    if (path.resolve(cwd) === path.resolve(this.cwd)) return "main" as const;
    this.assertManagedRoot();
    const id = path.basename(cwd);
    if (!SUBAGENT_ID_PATTERN.test(id) || path.resolve(cwd) !== path.resolve(this.worktreeRoot, id))
      throw Error("Unknown child workspace.");
    const directory = resolveSafePath(this.cwd, path.resolve(cwd));
    if (!fs.lstatSync(directory).isDirectory()) throw Error("Missing child worktree.");
    const git = (...args: string[]) => this.git(["rev-parse", ...args], directory).trim();
    const branch = git("--abbrev-ref", "HEAD");
    if (
      !WORKTREE_BRANCH_PATTERN.test(branch) || !branch.startsWith("cobun-wt-" + id + "-")
      || fs.realpathSync.native(git("--show-toplevel")) !== fs.realpathSync.native(directory)
      || fs.realpathSync.native(git("--path-format=absolute", "--git-common-dir"))
        !== fs.realpathSync.native(
          this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(),
        )
    )
      throw Error("Child workspace does not belong to this repository.");
    return { id, branch, head: git("HEAD") };
  }

  /** Reattach only to the original checkout. Never substitute the parent working tree. */
  public reopenWorkspace(reference: { id: string; branch: string; head: string }): string {
    if (!SUBAGENT_ID_PATTERN.test(reference.id)) throw Error("Invalid child workspace.");
    const directory = resolveSafePath(this.worktreeRoot, reference.id);
    const actual = this.identifyWorkspace(directory);
    if (actual === "main" || actual.branch !== reference.branch || actual.head !== reference.head)
      throw Error("Child checkout changed since dispatch. Inspect the saved worktree.");
    return directory;
  }

  /** Resume a clean, managed integration on the same destination and ancestry. */
  public reopenIntegration(saved: {
    workspace: { id: string; branch: string; head: string };
    baseCommit: string;
    baselineCommit?: string;
    destinationRef: string;
  }): WorktreeSession {
    const { workspace, baseCommit, baselineCommit, destinationRef } = saved;
    if (
      !workspace.id.startsWith("integration_")
      || ![baseCommit, baselineCommit ?? baseCommit].every(id =>
        /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id)
      )
    )
      throw Error("Invalid integration checkpoint.");
    const directory = this.reopenWorkspace(workspace);
    const session = {
      path: directory,
      branchName: workspace.branch,
      baseCommit,
      baselineCommit,
      destinationRef,
    };
    this.assertDestination(session);
    this.git(
      ["merge-base", "--is-ancestor", baseCommit, baselineCommit ?? workspace.head],
      directory,
    );
    if (baselineCommit)
      this.git(["merge-base", "--is-ancestor", baselineCommit, workspace.head], directory);
    if (
      this.git(
        ["status", "--porcelain=v1", "--untracked-files=all", "--", ".", ":(exclude).cobun"],
        directory,
      )
    )
      throw Error("Integration workspace changed after the checkpoint.");
    return session;
  }

  /** Read the net delta between sealed Git objects. Never execute a preview server or a diff driver. */
  public previewIntegration(
    saved: Parameters<WorktreeManager["reopenIntegration"]>[0],
    page?: string,
  ) {
    const session = this.reopenIntegration(saved);
    const base = saved.baselineCommit ?? saved.baseCommit;
    const head = saved.workspace.head;
    const diff = [
      "--literal-pathspecs",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--no-relative",
      "--src-prefix=a/",
      "--dst-prefix=b/",
    ];
    const read = (args: string[]) => {
      const bytes = this.gitBuffer(args, session.path);
      if (bytes.byteLength > 1024 * 1024) throw Error("Preview input exceeds 1 MiB.");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    };
    const paths = read([...diff, "--name-only", "-z", base, head, "--"]).split("\0").filter(
      Boolean,
    );
    if (!paths.length || paths.length > 80) throw Error("Preview needs 1 to 80 changed files.");
    // Treat both halves of a rename as one unsupported operation.
    const renamed = new Set(
      read([...diff, "--find-renames", "--diff-filter=R", "--name-status", "-z", base, head, "--"])
        .split("\0").filter((file, i) => file && i % 3 !== 0),
    );
    // A hunk line always starts with a marker. Check the header against the literal path
    // before taking a batched delta, and fall back for quoted names or type changes.
    const batch = this.gitBuffer([...diff, "--full-index", base, head, "--"], session.path);
    if (batch.byteLength > 4 * 1024 * 1024) throw Error("Preview exceeds 4 MiB.");
    const chunks = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(batch)
      .split(/(?=^diff --git )/m);
    const changes = paths.map((file, index) => {
      if (
        isSensitiveSnapshotPath(file) || file.includes("\\") || /[\p{Cc}\p{Cf}]/u.test(file)
        || redactSecrets(file) !== file
      ) throw Error("Unsafe or sensitive preview path.");
      if (renamed.has(file)) return { file, patch: null };
      const patch = chunks.length === paths.length
          && chunks[index].startsWith("diff --git a/" + file + " b/" + file + "\n")
        ? chunks[index]
        : read([...diff, "--full-index", base, head, "--", file]);
      if (Buffer.byteLength(patch) > 1024 * 1024) throw Error("Preview input exceeds 1 MiB.");
      if (
        !patch
        || /^Binary files |^(?:old mode |new mode |new file mode |deleted file mode |index .* )(?:120000|160000)$/m
          .test(patch)
        || redactSecrets(patch) !== patch
      ) return { file, patch: null };
      return { file, patch };
    });
    let html: string | undefined;
    if (page !== undefined) {
      if (!/\.html?$/i.test(page) || !changes.some(change => change.file === page && change.patch))
        throw Error("Choose a changed HTML file with a readable text diff.");
      if (!/^100(?:644|755) blob /.test(read(["--literal-pathspecs", "ls-tree", head, "--", page])))
        throw Error("Preview page must be an ordinary file in the candidate.");
      html = read(["cat-file", "blob", head + ":" + page]);
      if (redactSecrets(html) !== html) throw Error("Sensitive page omitted.");
    }
    return { base, head, changes, html };
  }

  /** Rebuild the requested files from sealed objects, without editing the paused branch. */
  public forkSelection(
    saved: Parameters<WorktreeManager["reopenIntegration"]>[0],
    files: readonly string[],
  ) {
    const { base, changes } = this.previewIntegration(saved);
    const selected = changes.filter(change => files.includes(change.file));
    if (
      !selected.length || selected.length !== files.length
      || selected.some((change, i) => change.file !== files[i] || !change.patch)
    ) throw Error("Choose complete, readable files from the current preview.");
    const delta = Buffer.from(selected.map(change => change.patch).join(""));
    const fork = this.createWorktree(generateId("selection").slice(0, 24), { baseCommit: base });
    try {
      this.applyPatch(fork.path, delta);
      fork.baseCommit = saved.baseCommit;
      fork.baselineCommit = base;
      fork.destinationRef = saved.destinationRef;
      this.assertDestination(fork);
      const changed = this.listChangedFiles(fork);
      if (changed.length !== files.length || changed.some(file => !files.includes(file)))
        throw Error("The selected changes could not be reproduced.");
      return fork;
    } catch (error) {
      this.discardWorktree(fork);
      throw error;
    }
  }

  /** Check an exact, ordered selection from the paused stage without writing the worktree or index. */
  public checkPreviewPatch(
    saved: Parameters<WorktreeManager["reopenIntegration"]>[0],
    file: string,
  ) {
    const input = readBoundedRegularFileBuffer(resolveSafePath(this.cwd, file), 4 * 1024 * 1024);
    if (!input?.length) throw Error("Choose a nonempty preview patch inside this project.");
    const snapshot = this.previewIntegration(saved);
    const files: string[] = [];
    let offset = 0;
    for (const change of snapshot.changes) {
      if (!change.patch) continue;
      const bytes = Buffer.from(change.patch);
      if (input.subarray(offset, offset + bytes.length).equals(bytes)) {
        files.push(change.file);
        offset += bytes.length;
      }
    }
    if (!files.length || offset !== input.length)
      throw Error("Patch differs from this stage. Export the selected files again.");
    // From a subdirectory Git may silently skip patches outside that directory.
    if (this.git(["rev-parse", "--show-prefix"]).trim())
      throw Error("Check preview patches from the project root.");
    try {
      execFileSync("git", worktreeGitArgs(["apply", "--check", "--whitespace=nowarn", "-"]), {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        cwd: this.cwd,
        input,
        stdio: ["pipe", "ignore", "pipe"],
      });
    } catch {
      throw Error("Patch check failed. Review local edits and file paths before continuing.");
    }
    return { head: snapshot.head, files };
  }

  /** Freeze a validated integration stage for dependent writers, retaining the original merge base. */
  public checkpointIntegration(session: WorktreeSession): string {
    this.assertManagedSession(session);
    this.commitWorktreeChanges(session);
    return this.git(["rev-parse", "HEAD"], session.path).trim();
  }

  /** Freeze a writer before comparing the workspace with its verification receipt. */
  public pinWriter(session: WorktreeSession): void {
    if (this.pinnedWriters.has(session)) throw Error("Writer already finalized.");
    this.pinnedWriters.set(session, this.checkpointIntegration(session));
  }

  private writerRevision(session: WorktreeSession): string {
    const revision = this.pinnedWriters.get(session);
    if (!revision) return this.checkpointIntegration(session);
    const status = this.git([
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--",
      ".",
      ":(exclude).cobun",
    ], session.path);
    if (
      status || this.git(["rev-parse", "HEAD"], session.path).trim() !== revision
      || this.git(["rev-parse", "--symbolic-full-name", "HEAD"], session.path).trim()
        !== "refs/heads/" + session.branchName
    )
      throw Error("Writer changed after handoff. Preserving the worktree.");
    return revision;
  }

  public mergeAndCleanup(session: WorktreeSession): WorktreeMergeResult {
    try {
      this.assertManagedSession(session);
      this.assertDestination(session);
    } catch (error: unknown) {
      return { success: false, error: toErrorMessage(error), preserved: true };
    }
    if (!this.isGitRepo()) {
      return {
        success: false,
        error: "Main workspace is not a git repository.",
        preserved: true,
      };
    }

    try {
      this.commitWorktreeChanges(session);
    } catch (error: unknown) {
      return {
        success: false,
        error: `Failed to commit worktree changes: ${toErrorMessage(error)}`,
        preserved: true,
      };
    }

    // A checkout can also move while Git is preparing the agent commit.
    try {
      this.assertDestination(session);
    } catch (error) {
      return { success: false, error: toErrorMessage(error), preserved: true };
    }
    try {
      if (session.baselineCommit) {
        this.applyAgentDelta(session);
      } else {
        this.git(["merge", "--ff-only", "--no-edit", session.branchName]);
      }
    } catch (error: unknown) {
      const conflictFiles = session.baselineCommit ? [] : this.getConflictFiles();
      return {
        success: false,
        conflictFiles,
        error: `Failed to merge worktree branch: ${toErrorMessage(error)}`,
        preserved: true,
      };
    }

    try {
      this.git(["worktree", "remove", session.path]);
      this.git([
        "branch",
        session.baselineCommit ? "-D" : "-d",
        session.branchName,
      ]);
    } catch (error: unknown) {
      return {
        success: true,
        error: `Changes were merged, but cleanup is incomplete: ${toErrorMessage(error)}`,
        preserved: true,
      };
    }

    return { success: true };
  }

  /**
   * Combine independent writer deltas inside another managed worktree. The
   * main workspace remains untouched until the integration worktree passes
   * review and is merged with `mergeAndCleanup`.
   */
  public integrateWorktrees(
    sources: WorktreeSession[],
    target: WorktreeSession,
  ): WorktreeIntegrationResult {
    try {
      this.assertManagedSession(target);
      for (const source of sources) {
        this.assertManagedSession(source);
        if (
          path.resolve(source.path) === path.resolve(target.path)
          || source.branchName === target.branchName
        ) {
          throw new Error("A writer worktree cannot integrate into itself.");
        }
      }
    } catch (error: unknown) {
      return { success: false, error: toErrorMessage(error), preserved: true };
    }

    let integratedCount = 0;
    try {
      const deltas: Buffer[] = [];
      for (const source of sources) {
        const revision = this.writerRevision(source);
        const baseline = source.baselineCommit || source.baseCommit;
        if (!baseline) {
          throw new Error(
            `Writer worktree has no trusted baseline: ${source.branchName}`,
          );
        }
        const delta = this.gitBuffer(
          [
            "diff",
            "--binary",
            "--no-ext-diff",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            baseline,
            revision,
          ],
          source.path,
        );
        if (delta.length) deltas.push(delta);
      }
      // Validate the full patch before changing files. Never reset or clean unrelated edits.
      if (deltas.length) this.applyPatch(target.path, Buffer.concat(deltas));
      integratedCount = sources.length;
    } catch (error: unknown) {
      return {
        success: false,
        integratedCount,
        error: `Failed to integrate writer changes: ${toErrorMessage(error)}`,
        preserved: true,
      };
    }

    const cleanupErrors: string[] = [];
    for (const source of sources) {
      try {
        this.discardWorktree(source);
      } catch (error: unknown) {
        cleanupErrors.push(`${source.branchName}: ${toErrorMessage(error)}`);
      }
    }
    return {
      success: true,
      integratedCount,
      ...(cleanupErrors.length
        ? {
          preserved: true,
          error: `Writer changes were integrated, but cleanup is incomplete: ${
            cleanupErrors.join(" | ")
          }`,
        }
        : {}),
    };
  }

  /** List the complete writer delta before integration or review. */
  public listChangedFiles(session: WorktreeSession): string[] {
    this.assertManagedSession(session);
    const baseline = session.baselineCommit || session.baseCommit;
    if (!baseline) {
      throw new Error(
        `Managed worktree has no trusted baseline: ${session.branchName}`,
      );
    }
    // Git normally reports only the destination of a rename. The source deletion
    // must satisfy the same ownership policy as the new file.
    const tracked = this.git(
      ["diff", "--no-renames", "--no-ext-diff", "--name-only", "-z", baseline, "--"],
      session.path,
    )
      .split("\0")
      .filter(Boolean);
    const untracked = this.git(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      session.path,
    )
      .split("\0")
      .filter(Boolean);
    const files = Array.from(new Set([...tracked, ...untracked]));
    // Git emits slash-separated paths even on Windows. A literal backslash on
    // POSIX cannot be safely interpreted by the portable ownership matcher.
    if (files.some(file => file.includes("\\")))
      throw Error("Ambiguous writer path in workspace delta.");
    return files
      .filter((file) => file !== ".cobun" && !file.startsWith(".cobun/"))
      .sort();
  }

  public discardWorktree(session: WorktreeSession): void {
    this.assertManagedSession(session);
    if (fs.existsSync(session.path)) {
      this.git(["worktree", "remove", "--force", session.path]);
    }
    try {
      this.git(["branch", "-D", session.branchName]);
    } catch {
      // The branch may not have been created or may already be gone.
    }
  }

  private assertManagedRoot(): void {
    const root = resolveSafePath(this.cwd, path.resolve(this.worktreeRoot));
    for (const dir of [path.dirname(root), root]) {
      const stats = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stats && !stats.isDirectory())
        throw Error("The managed worktree root must be a real directory.");
    }
  }

  private assertManagedSession(session: WorktreeSession): void {
    this.assertManagedRoot();
    const stats = fs.lstatSync(session.path, { throwIfNoEntry: false });
    if (stats && !stats.isDirectory()) throw Error("Expected a real managed worktree directory.");
    if (!WORKTREE_BRANCH_PATTERN.test(session.branchName)) {
      throw new Error(`Invalid managed worktree branch: ${session.branchName}`);
    }
    const expectedRoot = path.resolve(this.worktreeRoot);
    const sessionPath = path.resolve(session.path);
    const relativePath = path.relative(expectedRoot, sessionPath);
    if (
      !relativePath
      || relativePath.startsWith("..")
      || path.isAbsolute(relativePath)
      || relativePath.includes(path.sep)
    ) {
      throw new Error(
        `Worktree path is outside the managed root: ${session.path}`,
      );
    }
  }

  private getConflictFiles(): string[] {
    try {
      return this.git(["diff", "--name-only", "--diff-filter=U"])
        .split(/\r?\n/)
        .map((file) => file.trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  private stageProjectChanges(cwd: string): boolean {
    // A literal excluded directory still triggers Git's ignored-path error when
    // the project ignores .cobun/. Globs avoid explicitly naming that directory.
    this.git(
      ["add", "-A", "--", ".", ":(exclude,glob)**/.cobun", ":(exclude,glob)**/.cobun/**"],
      cwd,
    );
    const staged = this.git(["diff", "--cached", "--name-only", "--no-renames", "-z"], cwd).split(
      "\0",
    ).filter(Boolean);
    if (staged.some(file => file.split("/").includes(".cobun")))
      throw Error("Refusing to commit staged CoBun runtime state.");
    return staged.length > 0;
  }

  private assertDestination(session: WorktreeSession): void {
    const directory = this.git(["rev-parse", "--absolute-git-dir"]).trim();
    if (
      ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"].some(
        name => fs.existsSync(path.join(directory, name)),
      )
    ) throw Error("Finish the existing Git operation before applying the preserved worktree.");
    if (
      session.destinationRef && (
        this.git(["rev-parse", "--symbolic-full-name", "HEAD"]).trim() !== session.destinationRef
        || this.git(["rev-parse", "HEAD"]).trim() !== session.baseCommit
      )
    )
      throw Error(
        "The destination checkout changed. Review the preserved worktree before merging.",
      );
  }

  private commitWorktreeChanges(session: WorktreeSession): void {
    if (
      this.git(["rev-parse", "--symbolic-full-name", "HEAD"], session.path).trim()
      !== "refs/heads/" + session.branchName
    )
      throw Error("The managed branch changed before handoff.");
    if (!this.stageProjectChanges(session.path)) return;
    this.git(
      [
        "-c",
        "user.name=CoBun Agent",
        "-c",
        "user.email=agent@cobun.local",
        "commit",
        "--no-verify",
        "--no-gpg-sign",
        "-m",
        "subagent automatic worktree commit",
      ],
      session.path,
    );
  }

  private resolveRepoRoot(): string {
    try {
      return this.git(["rev-parse", "--show-toplevel"]).trim() || this.cwd;
    } catch {
      return this.cwd;
    }
  }

  /** Copy the user's tracked and safe untracked state into the isolated branch. */
  private snapshotWorkingTree(worktreePath: string): string | undefined {
    const repoRoot = this.resolveRepoRoot();
    const patch = this.gitBuffer(
      ["diff", "HEAD", "--binary", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"],
      repoRoot,
    );
    if (patch.length > 0) {
      execFileSync("git", ["apply", "--whitespace=nowarn", "-"], {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        cwd: worktreePath,
        input: patch,
        stdio: ["pipe", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      });
    }

    const untracked = this.git(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      repoRoot,
    )
      .split("\0")
      .filter(Boolean);
    for (const relativePath of untracked) {
      if (isSensitiveSnapshotPath(relativePath)) continue;
      const sourcePath = resolveSafePath(repoRoot, relativePath);
      const targetPath = resolveSafePath(worktreePath, relativePath);
      const stats = fs.lstatSync(sourcePath);
      if (stats.isSymbolicLink() || !stats.isFile()) continue;
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(sourcePath, targetPath);
    }

    if (!this.stageProjectChanges(worktreePath)) return undefined;
    this.git(
      [
        "-c",
        "user.name=CoBun Agent",
        "-c",
        "user.email=agent@cobun.local",
        "commit",
        "--no-verify",
        "--no-gpg-sign",
        "-m",
        "cobun workspace snapshot",
      ],
      worktreePath,
    );
    return this.git(["rev-parse", "HEAD"], worktreePath).trim();
  }

  /** Apply only the agent's delta, leaving the user's original dirty tree intact. */
  private applyAgentDelta(session: WorktreeSession): void {
    const delta = this.gitBuffer(
      [
        "diff",
        "--binary",
        "--no-ext-diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        session.baselineCommit!,
        session.branchName,
      ],
      session.path,
    );
    if (delta.length) this.applyPatch(this.resolveRepoRoot(), delta);
  }

  private applyPatch(cwd: string, delta: Buffer): void {
    execFileSync("git", ["apply", "--whitespace=nowarn", "-"], {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      cwd,
      input: delta,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  }

  private git(args: string[], cwd = this.cwd): string {
    return execFileSync("git", worktreeGitArgs(args), {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  private gitBuffer(args: string[], cwd = this.cwd): Buffer {
    return execFileSync("git", worktreeGitArgs(args), {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      cwd,
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  }
}

// Nested agent worktrees and their generated state can exceed MAX_PATH.
function worktreeGitArgs(args: string[]): string[] {
  return process.platform === "win32" ? ["-c", "core.longpaths=true", ...args] : args;
}

function isSensitiveSnapshotPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const name = path.basename(normalized);
  const segments = normalized.split("/");
  return (
    normalized === ".cobun"
    || normalized.startsWith(".cobun/")
    || segments.some((segment) => SENSITIVE_SNAPSHOT_DIRECTORIES.has(segment))
    || SENSITIVE_SNAPSHOT_NAMES.has(name)
    || name === ".env"
    || name.startsWith(".env.")
    || name.startsWith("client_secret_")
    || /\.(?:jks|key|p12|pfx|pem)$/.test(name)
  );
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
