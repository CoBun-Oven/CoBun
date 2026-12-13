import { indexPolicy, type IndexPolicy } from "./indexing/IndexPolicy.js";
import { redactSecrets } from "@cobun-oven/shared";
import { ConfigLoader, type CoBunConfig } from "@cobun-oven/config";
import type { ContextPack } from "./types.js";
import { detectProject } from "@cobun-oven/workspace";
import { contextPathFilter } from "./ContextAccess.js";
import { FileSummarizer } from "./FileSummarizer.js";
import { fitContext, contextLimit } from "./assembly/ContextBudget.js";
import {
  selectContextFiles,
  collectContextFiles,
  type ContextFile,
} from "./assembly/ContextFiles.js";
import { SkillContext } from "./skills/SkillContext.js";
import { loadProjectInstructions } from "./ProjectInstructions.js";
import {
  CodebaseContextRetriever,
  selectCodebaseRetrievalMode,
} from "./retrieval/CodebaseContextRetriever.js";
import {
  getWorkspaceRetrievalService,
  type WorkspaceRetrievalService,
} from "./retrieval/WorkspaceRetrievalService.js";

export interface ContextBuildOptions {
  config?: CoBunConfig;
  maxTokens?: number;
  forcedSkills?: readonly string[];
  extraRules?: readonly string[];
  signal?: AbortSignal;
}

/** Coordinate one run's context sources. Only immutable discovery and index snapshots are shared. */
export class ContextPackBuilder {
  private readonly summarizer: FileSummarizer;
  private readonly retrieval: WorkspaceRetrievalService;
  private readonly skills: SkillContext;
  private requestedRetrieval = false;
  private activePolicy?: IndexPolicy;
  private readonly retrievalLifetime = new AbortController();

  constructor(
    private readonly cwd: string,
    private readonly retrievalOptions: { lexicalOnly?: boolean } = {},
  ) {
    this.summarizer = new FileSummarizer(cwd);
    this.skills = new SkillContext(cwd);
    this.retrieval = getWorkspaceRetrievalService(cwd);
  }

  public invalidateSkillsCache(): void {
    this.skills.invalidate();
  }

  /** Resolve the active run's policy once and apply one hard limit after all sources settle. */
  public async build(
    relevantFiles: readonly ContextFile[],
    userQuery?: string,
    options: ContextBuildOptions = {},
  ): Promise<ContextPack> {
    const signal = this.retrievalSignal(options.signal);
    signal.throwIfAborted();
    const maxTokens = contextLimit(options.maxTokens);
    const config = options.config ?? ConfigLoader.loadSync(this.cwd);
    const files = selectContextFiles(this.cwd, relevantFiles, config);
    const projectIndex = detectProject(this.cwd);
    const projectInstructions = redactSecrets(
      loadProjectInstructions(this.cwd, files.map(file => file.path), {
        extraRules: options.extraRules,
        allowWorkspaceSource: contextPathFilter(this.cwd, config),
      }),
    );
    const mode = selectCodebaseRetrievalMode(userQuery, config.context.autoCodebaseRetrieval);
    const policy = mode === "off" ? undefined : indexPolicy(config, this.retrievalOptions);
    this.activePolicy = policy;
    this.requestedRetrieval = !!policy;
    const [skills, packedFiles, codebaseContext] = await Promise.all([
      this.skills.load(config, userQuery, options.forcedSkills, signal),
      collectContextFiles(files, this.summarizer, maxTokens, signal),
      mode !== "off" && userQuery
        ? new CodebaseContextRetriever(this.cwd, this.retrieval).retrieve(
          userQuery,
          config,
          mode,
          signal,
          policy,
        )
        : undefined,
    ]);
    signal.throwIfAborted();
    const pack = fitContext({
      projectIndex,
      projectInstructions,
      skillsIndex: skills.index,
      activeSkills: skills.active,
      relevantFiles: packedFiles,
      codebaseContext,
    }, maxTokens);
    return {
      ...pack,
      skillDiagnostics: skills.diagnostics,
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
    };
  }

  /** Coalesce codebase prewarming with any retrieval requested by this run. */
  public warmCodebaseRetrieval(signal?: AbortSignal): Promise<void> {
    this.requestedRetrieval = true;
    return this.retrieval.warm({ policy: this.activePolicy, signal: this.retrievalSignal(signal) });
  }

  /** Reuse the retrieval service's published landmark map for the task prompt. */
  public getPublishedRepoMap(maxTokens: number, signal?: AbortSignal): Promise<string> {
    return this.retrieval.getPublishedRepoMap(maxTokens, this.retrievalSignal(signal));
  }

  /** Ensure the next retrieval observes successful workspace mutations. */
  public invalidateCodebaseRetrieval(): void {
    this.retrieval.invalidate();
  }

  /** Drain tracked indexing work before a short-lived workspace can close. */
  public async settleBackgroundWork(signal?: AbortSignal): Promise<void> {
    if (this.requestedRetrieval)
      await this.retrieval.settle({
        policy: this.activePolicy,
        signal: this.retrievalSignal(signal),
      });
  }

  /** Release this builder's indexing requests before workspace shutdown. */
  public drainBackgroundWork(): Promise<void> {
    this.retrievalLifetime.abort();
    this.requestedRetrieval = false;
    this.activePolicy = undefined;
    this.skills.invalidate();
    return this.retrieval.drain();
  }

  private retrievalSignal(signal?: AbortSignal): AbortSignal {
    const lifetime = this.retrievalLifetime.signal;
    return signal ? AbortSignal.any([signal, lifetime]) : lifetime;
  }
}
