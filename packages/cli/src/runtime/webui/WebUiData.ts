import { mediaModelOptions } from "@cobun-oven/tools";
import { generatedMedia } from "../GeneratedMedia.js";
import { workbenchLayout } from "./WorkbenchFiles.js";
import { createHash } from "node:crypto";
import { sidebarPinKey, sidebarPinOwner } from "../../workspace-protocol/SidebarOrder.js";
import { readSidebarOrder, orderedRows } from "../SidebarOrder.js";
import { readUiLayoutState } from "../UiLayoutState.js";
import { ProviderProfileStore } from "@cobun-oven/config";
import {
  defaultTaskDirectory,
  STANDALONE_TASKS_ID,
  standaloneTaskStore,
} from "../ChatWorkspace.js";
import { taskEfforts } from "../CatalogEfforts.js";
import { oauthServices } from "../oauth/ProviderGrants.js";
import type { ModelSpecs, WebUiRuntimeStatusSnapshot } from "../../workspace-protocol/Snapshots.js";
import { countWebUiMessages } from "./WebUiHistory.js";
export {
  collectWebUiMessagePage,
  collectWebUiMessages,
  type WebUiMessagePage,
} from "./WebUiHistory.js";
import {
  redactAuditText,
  SessionStore,
  SessionUsageSchema,
  TurnReceiptStore,
} from "@cobun-oven/session";
import { canRefreshServer, historyVersion } from "./WebUiMaintenance.js";
import { projectSnapshot } from "./WebUiProjectState.js";
import { BackgroundTaskStatusSchema, redactSecrets } from "@cobun-oven/shared";
import {
  discoverAgentProfiles,
  isFullAccessEnabled,
  resolveWebSearchProvider,
} from "@cobun-oven/config";
import {
  discoverSkills,
  hasExplicitMarker,
  peekWorkspaceIndexStatus,
  validateSkillCatalogBundles,
} from "@cobun-oven/context-engine";
import { relative } from "path";
import { isDefaultSessionTitle } from "../SessionTitles.js";
import { buildCacheDiagnostics } from "../CacheDiagnostics.js";
import {
  formatModelOptionLabel,
  getProviderModelCandidates,
  isCompatibleGateway,
  isOfficialDeepSeekProvider,
} from "../ModelCatalog.js";
import { createProviderFromConfig } from "../ProviderFactory.js";
import {
  listConfiguredWebUiProviderIds,
  listWebUiProviderProfiles,
} from "../providers/ProviderAuthService.js";
import type {
  ActiveWebTurn,
  WebUiBackgroundTaskSnapshot,
  WebUiApprovalSnapshot,
  WebUiMissionControlSnapshot,
  WebUiOptions,
  WebUiQueuedInputSnapshot,
  WebUiTaskStatus,
} from "./WebUiContracts.js";
import { safeWebLabel as safeLabel, safeWebText, sanitizeBaseUrl } from "./WebUiSecurity.js";
import { summarizeWebUiAgentRuns } from "./WebUiAgentData.js";
import { loadCustomCommands } from "../../commands/customCommands.js";
import { BUILTIN_SLASH_COMMANDS } from "../../workspace-input/SlashCommandCatalog.js";
import { summarizeWorkflowDependencies } from "./WebUiWorkflowDependencies.js";

const OS_METADATA_BASENAMES = new Set([".ds_store", ".localized", "thumbs.db"]);

/** Filter and rank workspace-relative file paths for the Web UI picker. */
export function filterWebUiCompletionFiles(
  files: string[],
  rawQuery: string,
  limit = 60,
): string[] {
  const query = rawQuery.trim().toLocaleLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  const normalized = Array.from(
    new Set(
      files
        .map((file) => normalizeSafeWebUiPath(file))
        .filter((file): file is string => Boolean(file)),
    ),
  );

  return normalized
    .filter((file) => {
      const lower = file.toLocaleLowerCase();
      const basename = lower.split("/").pop() ?? lower;
      if (
        OS_METADATA_BASENAMES.has(basename)
        && !(query && terms.some((term) => basename.includes(term)))
      ) {
        return false;
      }
      return terms.every((term) => lower.includes(term));
    })
    .sort((left, right) => {
      const leftScore = completionFileScore(left, query);
      const rightScore = completionFileScore(right, query);
      return leftScore - rightScore || left.localeCompare(right);
    })
    .slice(0, Math.max(1, Math.min(100, limit)));
}

/** Normalize active context files into a bounded browser-safe summary. */
export function summarizeWebUiContextFiles(
  value: unknown,
  limit = 24,
): {
  files: Array<{ path: string; readOnly: boolean; pinned?: boolean }>;
  total: number;
  truncated: boolean;
} {
  const files: Array<{ path: string; readOnly: boolean; pinned?: boolean }> = [];
  const seen = new Set<string>();
  if (Array.isArray(value)) {
    for (const candidate of value) {
      if (!isRecord(candidate)) continue;
      const path = normalizeSafeWebUiPath(candidate.path);
      if (!path || seen.has(path)) continue;
      seen.add(path);
      files.push({
        path,
        readOnly: candidate.readOnly === true,
        ...(candidate.pinned === true ? { pinned: true } : {}),
      });
    }
  }
  const safeLimit = Math.max(1, Math.min(100, limit));
  return {
    files: files.slice(0, safeLimit),
    total: files.length,
    truncated: files.length > safeLimit,
  };
}

function normalizeSafeWebUiPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
  if (
    !path
    || /[\u0000-\u001f\u007f]/.test(path)
    || path.startsWith("/")
    || /^[a-zA-Z]:\//.test(path)
    || path.split("/").some((segment) => segment === "..")
  ) {
    return undefined;
  }
  return path;
}

function completionFileScore(file: string, query: string): number {
  const lower = file.toLocaleLowerCase();
  const basename = lower.slice(lower.lastIndexOf("/") + 1);
  const depth = file.split("/").length - 1;
  if (!query) return depth * 100 + file.length;
  if (basename === query) return 0;
  if (basename.startsWith(query)) return 100 + depth * 4 + file.length;
  if (basename.includes(query)) return 200 + depth * 4 + file.length;
  if (lower.startsWith(query)) return 300 + depth * 4 + file.length;
  return 400 + lower.indexOf(query) + depth * 4 + file.length;
}

/** Build the credential-safe status snapshot returned by `/api/status`. */
export function collectWebUiStatus(
  options: WebUiOptions,
  activeTurn: ActiveWebTurn | undefined,
) {
  const { cwd, config, loop } = options;
  const fullAccess = isFullAccessEnabled(config);
  const sessions = safeCall(() => loop?.getSessions?.()) || [];
  const relevantFiles = safeCall(() => loop?.getRelevantFiles?.()) || [];
  const historyMessages = countWebUiMessages(loop);
  const sessionId = safeCall(() => loop?.getSessionId?.()) || "";
  const draft = !!loop?.isDraft?.();
  const latest = !draft && !activeTurn
    && new TurnReceiptStore(cwd, config.session.path, sessionId).lookup();
  const observed = latest && latest.status === "running";
  if (observed) {
    activeTurn = {
      id: latest.turnId,
      sessionId,
      startedAt: latest.startedAt,
      cancelRequested: false,
    };
  }
  const providerId = config.provider.default || "unknown";
  const provider = config.providers[providerId] || {};
  const activeModel = getActiveModel(options);
  const sessionModels = safeCall(() => loop?.getSessionModels?.());
  const mediaChoice = (choice?: { provider: string; model: string }) =>
    choice && ({
      provider: redactSecrets(choice.provider),
      model: redactSecrets(choice.model),
    });
  const modelOverride = safeCall(() => loop?.getModelOverride?.());
  const contextStatus = safeCall(() => loop?.getContextWindowStatus?.());
  const projectMemory = safeCall(() => loop?.getProjectMemory?.());
  const agentRuns = summarizeWebUiAgentRuns(safeCall(() => options.getAgentRuns?.()) || []);
  if (options.canControlAgent) {
    for (const run of agentRuns)
      for (const agent of run.agents) {
        agent.canControl = !!activeTurn && !observed && agent.status === "running"
          && !!safeCall(() => options.canControlAgent?.(agent.id));
      }
  }
  const currentTeam = agentRuns.find(run => run.current);
  const taskPlan = currentTeam?.assignments?.length
    ? {
      binding: undefined,
      items: currentTeam.assignments.map(item => {
        const member = [...currentTeam.agents].reverse().find(agent =>
          currentTeam.assignments?.length === 1
            ? agent.role.startsWith("coder:")
            : agent.role === "writer:" + item.id
        );
        const status = member?.status === "completed"
          ? "completed" as const
          : member?.status === "running"
          ? "in_progress" as const
          : "pending" as const;
        return { ...item, status };
      }),
    }
    : safeCall(() => loop?.getTaskPlan?.());
  const notes = taskPlan?.binding;
  const delivery = notes?.deliverables?.length
    ? safeCall(() => loop?.getTaskDelivery?.())
    : undefined;
  const planText = (text: string) => safeWebText(redactAuditText(text), 1000);
  const planNotes = (texts: string[]) =>
    texts.slice(0, 8).map(text => planText(text).slice(0, 300));
  const sessionMetrics = safeCall(() => loop?.getSessionMetrics?.());
  const backgroundTasks = summarizeWebUiBackgroundTasks(
    safeCall(() =>
      loop?.getBackgroundTasks?.().filter(task =>
        !("sessionId" in task) || task.sessionId === sessionId
      )
    ),
  );
  const mcpHealthByServer = new Map(
    (safeCall(() => loop?.listMcpHealth?.()) ?? []).map((entry) => [entry.serverName, entry]),
  );
  const inputQueue = summarizeWebUiInputQueue(
    safeCall(() => loop?.getQueuedInputHeaders?.() ?? loop?.getQueuedInputs?.()),
  );
  const recoveryReport = safeCall(() => loop?.getRecoveryReport?.());
  const review = summarizeWebUiReview(
    safeCall(() => loop?.getSessionReview?.()),
  );
  const approval = collectWebUiApproval(
    safeCall(() => options.getPendingApproval?.()),
  );
  const contextFiles = summarizeWebUiContextFiles(relevantFiles);
  const defaultTaskPath = defaultTaskDirectory();
  const rawProjects = (safeCall(() => options.getProjects?.()) || [])
    .filter(entry => entry?.path !== defaultTaskPath);
  const project = projectSnapshot(cwd, rawProjects);
  const maintenance = options.workspaceMode === "task" && !!options.maintainRuntime
    && !draft && !!sessionId && !activeTurn && !project.projectArchivedAt;
  const normalizedSessions = normalizeSessions(
    sessions,
    sessionId,
    config.language,
    project.projectArchivedAt,
  );
  const recentSessions = normalizedSessions.filter(
    (session) => session.active || !session.archived,
  );
  const archivedSessions = normalizedSessions.filter(
    (session) => !session.active && session.archived,
  );
  const standalone =
    options.workspaceMode === "task" && options.openProject && cwd !== defaultTaskPath
      ? normalizeSessions(
        safeCall(() => standaloneTaskStore(config.session.path)?.listSessions()),
        "",
        config.language,
      )
      : undefined;
  const activeRawSession = Array.isArray(sessions)
    ? sessions.find((s) => isRecord(s) && s.id === sessionId)
    : undefined;
  // Standalone Chat may be displaying a session whose last turn ran in another host.
  const storedUsage = options.workspaceMode === "chat"
    ? SessionUsageSchema.safeParse(activeRawSession).data
    : undefined;
  const rawForkedFrom = isRecord(activeRawSession) && isRecord(activeRawSession.forkedFrom)
    ? activeRawSession.forkedFrom
    : undefined;
  const forkedFrom = rawForkedFrom && typeof rawForkedFrom.sessionId === "string"
    ? {
      sessionId: rawForkedFrom.sessionId.slice(0, 200),
      ...(typeof rawForkedFrom.title === "string" && rawForkedFrom.title.trim()
        ? { title: safeLabel(rawForkedFrom.title, 120) }
        : {}),
      ...(typeof rawForkedFrom.messageIndex === "number"
          && Number.isInteger(rawForkedFrom.messageIndex)
          && rawForkedFrom.messageIndex >= 0
        ? { messageIndex: rawForkedFrom.messageIndex }
        : {}),
    }
    : null;
  const rawPathById = new Map(
    rawProjects
      .filter((entry) => entry && typeof entry.path === "string")
      .map((entry) => [String(entry.id || "").slice(0, 64), entry.path]),
  );
  const projectExpansion = readUiLayoutState().projectExpansion ?? [];
  const sidebarScope = options.workspaceMode === "chat"
    ? "chat"
    : cwd === defaultTaskPath
    ? "standalone"
    : project.workspaceProjectId
    ? "project:" + project.workspaceProjectId
    : "local:" + createHash("sha256").update(cwd).digest("hex").slice(0, 32);
  const order = readSidebarOrder();
  const sidebarOrder: Array<[string, string[]]> = [];
  const includeOrder = (scope: string, rows: { id: string }[]) => {
    const visible = new Set(rows.map(row => row.id));
    const ids = order.get(scope)?.filter(id => visible.has(id));
    if (ids?.length) sidebarOrder.push([scope, ids]);
  };
  const pinScope = sidebarScope === "chat" ? "chat-pins" : "pins";
  const pinOrder = order.get(pinScope);
  const visiblePins = new Set<string>();
  const collectPins = (scope: string, rows: { id: string }[]) => {
    for (const row of rows) visiblePins.add(sidebarPinKey(scope, row.id));
  };
  collectPins(sidebarScope, recentSessions.filter(row => row.pinned));
  if (standalone) collectPins("standalone", standalone.filter(row => row.pinned && !row.archived));
  collectPins("projects", project.projects.filter(row => row.pinnedAt && !row.archivedAt));
  // Keep projects with saved chat pins in the scan even outside the recent preview window.
  const pinnedScopes = new Set<string>();
  for (const key of pinOrder ?? []) {
    const owner = sidebarPinOwner(key);
    if (owner) pinnedScopes.add(owner);
  }
  includeOrder("projects", project.projects);
  includeOrder(sidebarScope, recentSessions);
  if (standalone) includeOrder("standalone", standalone);
  const expanded = new Map(projectExpansion);
  let scannedActiveProjects = 0;
  const projectsWithArchives = project.projects.map((item) => {
    let archivedChats: Array<{ id: string; title: string; updatedAt: string }> = [];
    let recentChats: Array<{ id: string; title: string; pinned: boolean }> = [];
    let pinnedChats: Array<{ id: string; title: string; updatedAt: string }> = [];
    if (item.archivedAt && item.id === project.workspaceProjectId) {
      archivedChats = archivedSessions.map(({ id, title, updatedAt }) => ({
        id,
        title,
        updatedAt,
      }));
    } else if (item.available && item.id !== project.workspaceProjectId) {
      const priority = Boolean(
        item.archivedAt || item.pinnedAt || expanded.get(item.id)
          || pinnedScopes.has("project:" + item.id),
      );
      if (!priority && scannedActiveProjects >= 24) return item;
      if (!priority) scannedActiveProjects += 1;
      const rawPath = rawPathById.get(item.id);
      if (rawPath) {
        const stored = safeCall(() =>
          new SessionStore(rawPath, config.session.path).listSessions()
        );
        if (Array.isArray(stored) && stored.length > 0) {
          const allNormalized = normalizeSessions(
            stored,
            "",
            config.language,
            item.archivedAt,
          );
          const relevantArchived = item.archivedAt
            ? allNormalized
            : allNormalized.filter((entry) => entry.archived);
          archivedChats = relevantArchived.slice(0, 50).map(({ id, title, updatedAt }) => ({
            id,
            title,
            updatedAt,
          }));
          if (!item.archivedAt) {
            const scope = "project:" + item.id;
            const activeOnly = orderedRows(
              allNormalized.filter(entry => !entry.archived),
              order.get(scope),
            );
            recentChats = activeOnly.filter(entry => !entry.pinned)
              .slice(0, 12).map(({ id, title, pinned }) => ({ id, title, pinned }));
            pinnedChats = activeOnly.filter(entry => entry.pinned)
              .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
          }
        }
      }
    }
    collectPins("project:" + item.id, pinnedChats);
    includeOrder("project:" + item.id, [...recentChats, ...pinnedChats]);
    return {
      ...item,
      ...(archivedChats.length > 0 ? { archivedChats } : {}),
      ...(recentChats.length > 0 ? { recentChats } : {}),
      ...(pinnedChats.length > 0 ? { pinnedChats } : {}),
    };
  });
  const savedPins = pinOrder?.filter(key => visiblePins.has(key));
  if (savedPins?.length) sidebarOrder.push([pinScope, savedPins]);
  const taskStatus: WebUiTaskStatus = activeTurn?.cancelRequested
    ? "cancelling"
    : approval
    ? "waiting_approval"
    : activeTurn
    ? "running"
    : "ready";
  const outcome = taskStatus !== "ready"
    ? undefined
    : !currentTeam
    ? safeCall(() => loop?.getTaskOutcome?.())
    : currentTeam.status === "running"
    ? undefined
    : currentTeam.reviewPending && !currentTeam.agents.some(agent => agent.status === "failed")
    ? "review_pending" as const
    : currentTeam.completedStages
    ? "paused" as const
    : currentTeam.status === "aborted"
    ? "stopped" as const
    : currentTeam.status === "failed" || currentTeam.status === "completed"
    ? currentTeam.status
    : undefined;

  const providerCaps = safeCall(() => {
    const instance = loop?.getProvider?.() ?? createProviderFromConfig(config);
    const modelCaps = instance.getModelCapabilities?.(activeModel);
    return {
      efforts: taskEfforts(instance, activeModel),
      toolCalls: modelCaps?.toolCalls ?? instance.capabilities.toolCalls,
      vision: Boolean(modelCaps?.vision ?? instance.capabilities.vision),
    };
  }) ?? { toolCalls: true, vision: false, efforts: [] };

  const rawIndexStatus = peekWorkspaceIndexStatus(cwd);
  const indexStatus = rawIndexStatus
    ? {
      state: rawIndexStatus.state,
      lastOutcome: rawIndexStatus.lastOutcome,
      generation: rawIndexStatus.generation,
      ...(rawIndexStatus.publishedGenerationId
        ? {
          publishedGenerationId: redactSecrets(rawIndexStatus.publishedGenerationId).slice(0, 80),
        }
        : {}),
      consecutiveFailures: rawIndexStatus.consecutiveFailures,
      pendingChanges: rawIndexStatus.pendingChanges,
      ...(rawIndexStatus.degradedReason
        ? { degradedReason: redactSecrets(rawIndexStatus.degradedReason).slice(0, 240) }
        : {}),
    }
    : undefined;

  const snapshot = {
    language: config.language,
    workspace: cwd,
    ...((options.openProject && options.allowProjects !== false) || cwd === defaultTaskPath
      ? { defaultTaskPath }
      : {}),
    canSwitchWorkspaceMode: Boolean(options.switchWorkspaceMode),
    ...project,
    projectExpansion,
    sidebarScope,
    workbenchLayout: workbenchLayout(options),
    sidebarOrder,
    projects: projectsWithArchives,
    ...(standalone
      ? {
        standaloneChats: {
          id: STANDALONE_TASKS_ID,
          recent: standalone.filter(chat => !chat.archived).map((
            { id, title, updatedAt, pinned },
          ) => ({ id, title, updatedAt, pinned })),
          archived: standalone.filter(chat => chat.archived).map(({ id, title, updatedAt }) => ({
            id,
            title,
            updatedAt,
          })),
        },
      }
      : {}),
    agentRuns,
    task: {
      status: taskStatus,
      ...(outcome ? { outcome } : {}),
      reason: approval?.reason || "",
    },
    agentTeam: {
      preset: config.agent.teamPreset,
      maxReviewAttempts: config.agent.maxReviewAttempts,
      maxReviewConcurrency: config.agent.maxReviewConcurrency,
    },
    agent: {
      maxIterations: config.agent.maxIterations,
      profile: config.agents.defaultProfile || "",
    },
    backgroundTasks,
    canInspectBackground: Boolean(loop?.inspectBackgroundTask),
    inputQueue,
    queueEditor: typeof loop?.getQueuedInputText === "function"
      || typeof loop?.getQueuedInputHeaders === "function"
      || typeof loop?.getQueuedInputs === "function",
    queueReceipts: typeof loop?.getQueuedInputReceipt === "function"
      && typeof loop?.settleQueuedInputRequest === "function",
    provider: {
      id: providerId,
      type: provider.type || "unknown",
      baseUrl: sanitizeBaseUrl(provider.baseUrl),
      toolCalls: providerCaps.toolCalls,
      vision: providerCaps.vision,
      options: listConfiguredWebUiProviderIds(config).map((id) => {
        const candidate = config.providers[id];
        return {
          id,
          label: candidate?.oauth && candidate.oauth !== "chatgpt"
            ? oauthServices[candidate.oauth].name
            : id,
          baseUrl: candidate?.oauth ? undefined : sanitizeBaseUrl(candidate?.baseUrl),
          modelCount: getProviderModelCandidates(config, id).length,
        };
      }),
    },
    models: config.models,
    activeModel,
    modelSpecs: activeModelSpecs(options, activeModel),
    sessionModels: {
      image: mediaChoice(sessionModels?.imageModel),
      video: mediaChoice(sessionModels?.videoModel),
    },
    modelSelection: options.workspaceMode === "chat" && sessionModels?.autoModel
      ? "__auto__"
      : options.workspaceMode === "chat"
      ? (modelOverride || activeModel)
      : (modelOverride || "__auto__"),
    ...(options.workspaceMode === "chat" ? {} : {
      reasoningEfforts: providerCaps.efforts ?? [],
      reasoningEffort: safeCall(() => loop?.getTaskEffort?.()) ?? "auto",
    }),
    modelRouting: options.workspaceMode === "chat" || modelOverride ? "locked" : "auto",
    canRefreshCatalog: Boolean(options.refreshCatalog),
    modelOptions: buildModelOptions(options, activeModel),
    permissions: {
      shellSandbox: fullAccess ? "off" : config.tools.bash.sandbox,
      mode: config.permissions.mode,
      fullAccess,
      writeApproval: config.permissions.requireApprovalForWrite,
      commandApproval: config.permissions.requireApprovalForBash,
      dangerousCommandsBlocked: config.permissions.blockDangerousCommands,
      secretsProtected: config.permissions.protectSecrets,
      workspaceBoundary: !fullAccess,
    },
    tools: {
      webSearch: {
        enabled: config.tools.webSearch.enabled,
        provider: resolveWebSearchProvider(config, options.workspaceMode ?? "task"),
        maxResults: config.tools.webSearch.maxResults,
      },
      mcp: {
        enabled: config.tools.mcp.enabled,
        servers: Object.entries(config.mcpServers).map(([name, server]) => {
          const health = mcpHealthByServer.get(name);
          return {
            name: redactAuditText(name).slice(0, 120),
            transport: server.transport,
            ...(health
              ? {
                canRefresh: maintenance && canRefreshServer(config, name, health),
                status: health.status,
                connected: health.connected,
                registeredTools: Math.max(0, Number(health.registeredTools) || 0),
                recoveryCount: Math.max(0, Number(health.recoveryCount) || 0),
                ...(health.protocol
                  ? { protocol: redactSecrets(String(health.protocol)).slice(0, 48) }
                  : {}),
                ...(health.lastError
                  ? { lastError: redactAuditText(String(health.lastError)).slice(0, 240) }
                  : {}),
              }
              : {}),
          };
        }),
      },
    },
    skills: {
      enabled: config.skills.enabled,
      activation: config.skills.activation,
      maxActive: config.skills.maxActive,
    },
    session: {
      activeId: sessionId,
      draft,
      goal: safeCall(() => loop?.getGoal?.()) || "",
      count: Array.isArray(sessions) ? sessions.length : 0,
      recent: recentSessions,
      archived: archivedSessions,
      historyMessages,
      forkedFrom,
      cost: storedUsage?.totalCostEstimate ?? safeCall(() => loop?.getSessionCost?.()) ?? 0,
      costKnown: storedUsage
        ? storedUsage.costEstimateKnown === true && !storedUsage.pendingCostEstimate
        : safeCall(() => loop?.isSessionCostKnown?.()) !== false,
      inputTokens: storedUsage?.totalInputTokens ?? safeCall(() => loop?.getTotalInputTokens?.())
        ?? 0,
      cacheReadTokens: storedUsage
        ? storedUsage.totalCacheReadTokens ?? 0
        : safeCall(() => loop?.getTotalCacheReadTokens?.()) ?? 0,
      outputTokens: storedUsage?.totalOutputTokens ?? safeCall(() => loop?.getTotalOutputTokens?.())
        ?? 0,
      metrics: sessionMetrics || null,
      recovery: recoveryReport
        ? {
          sessionId: String(recoveryReport.sessionId).slice(0, 200),
          previousState: String(recoveryReport.previousState).slice(0, 40),
          previousPhase: String(recoveryReport.previousPhase).slice(0, 200),
          attempt: Math.max(0, Number(recoveryReport.attempt) || 0),
          recoveryCount: Math.max(
            1,
            Number(recoveryReport.recoveryCount) || 1,
          ),
          repairedToolCalls: Math.max(
            0,
            Number(recoveryReport.repairedToolCalls) || 0,
          ),
          resetPlanItems: Math.max(
            0,
            Number(recoveryReport.resetPlanItems) || 0,
          ),
          recoveredAt: String(recoveryReport.recoveredAt).slice(0, 64),
        }
        : null,
    },
    memory: {
      enabled: projectMemory?.enabled !== false,
      count: projectMemory?.entries?.length || 0,
      entries: (projectMemory?.entries || []).slice(0, 20).map((entry) => ({
        id: entry.id,
        text: redactSecrets(
          (entry.key
            ? entry.key + " · "
              + (entry.expiresAt ? entry.expiresAt.slice(0, 16).replace("T", " ") + " UTC · " : "")
            : "") + entry.text,
        ).slice(0, 2100),
      })),
    },
    plan: {
      ...(notes?.purpose ? { purpose: notes.purpose } : {}),
      ...(notes?.constraints ? { constraints: planNotes(notes.constraints) } : {}),
      ...(notes?.acceptance ? { acceptance: planNotes(notes.acceptance) } : {}),
      ...(notes?.deliverables?.length
        ? {
          delivery: {
            confirmed: planNotes(delivery?.confirmed ?? []),
            outstanding: planNotes(delivery?.outstanding ?? notes.deliverables),
          },
        }
        : {}),
      count: taskPlan?.items?.length || 0,
      completed: taskPlan?.items?.filter((item) => item.status === "completed").length
        || 0,
      active: planText(taskPlan?.items?.find((item) => item.status === "in_progress")?.text || ""),
      items: (taskPlan?.items || []).slice(0, 100).map((item) => ({
        id: item.id,
        text: planText(item.text),
        status: item.status,
      })),
    },
    review,
    context: {
      canPin: !!loop?.setContextFilePinned,
      relevantFiles: contextFiles.total,
      files: contextFiles.files,
      filesTruncated: contextFiles.truncated,
      maxFiles: config.context.maxFilesToIndex,
      autoCompact: config.context.autoCompact,
      revision: maintenance && historyMessages > 0
        ? historyVersion(sessionId, safeCall(() => loop?.getHistoryRevision?.()))
        : undefined,
      compactThreshold: config.context.compactThreshold,
      model: contextStatus?.model || activeModel,
      ...(contextStatus?.capabilitySource === "safe-default" ? { estimatedLimit: true } : {}),
      maxContextTokens: finiteNumber(contextStatus?.maxContextTokens),
      compactAtTokens: finiteNumber(contextStatus?.compactAtTokens),
      estimatedHistoryTokens: finiteNumber(
        contextStatus?.estimatedHistoryTokens,
      ),
      utilization: finiteNumber(contextStatus?.utilization),
    },
    turn: activeTurn
      ? {
        active: true,
        id: activeTurn.id,
        sessionId: activeTurn.sessionId,
        startedAt: activeTurn.startedAt,
        cancelRequested: activeTurn.cancelRequested,
        ...(observed ? { observed: true } : {}),
      }
      : { active: false },
    approval,
    ...(indexStatus ? { indexStatus } : {}),
    cacheDiagnostics: redactSecrets(stripAnsi(buildCacheDiagnostics(cwd))),
    updatedAt: new Date().toISOString(),
  };
  return snapshot satisfies WebUiMissionControlSnapshot & WebUiRuntimeStatusSnapshot;
}

/** Bound task metadata before it crosses the local browser boundary. */
export function summarizeWebUiBackgroundTasks(
  value: unknown,
): WebUiBackgroundTaskSnapshot[] {
  return (Array.isArray(value) ? value : [])
    .filter(isRecord)
    .slice(0, 64)
    .map((task) => ({
      id: safeLabel(typeof task.id === "string" ? task.id : "", 200),
      status: BackgroundTaskStatusSchema.safeParse(task.status).data ?? "outcome_unknown",
      startedAt: safeLabel(
        typeof task.startedAt === "string" ? task.startedAt : "",
        64,
      ),
      endedAt: typeof task.endedAt === "string"
        ? safeLabel(task.endedAt, 64)
        : undefined,
      durationMs: typeof task.durationMs === "number" && Number.isFinite(task.durationMs)
        ? Math.max(0, task.durationMs)
        : null,
      exitCode: task.exitCode === null
        ? null
        : Number.isInteger(task.exitCode)
        ? Number(task.exitCode)
        : null,
      outputTruncated: task.outputTruncated === true,
    }))
    .filter((task) => task.id);
}

/** Expose queue intent without sending image bodies or unbounded text. */
export function summarizeWebUiInputQueue(
  value: unknown,
): WebUiQueuedInputSnapshot[] {
  const modes = new Set<WebUiQueuedInputSnapshot["mode"]>([
    "follow_up",
    "steer",
  ]);
  const sources = new Set<WebUiQueuedInputSnapshot["source"]>([
    "terminal",
    "web",
    "api",
  ]);
  return (Array.isArray(value) ? value : [])
    .filter(isRecord)
    .slice(0, 12)
    .map((item) => ({
      id: safeLabel(typeof item.id === "string" ? item.id : "", 200),
      mode: typeof item.mode === "string"
          && modes.has(item.mode as WebUiQueuedInputSnapshot["mode"])
        ? (item.mode as WebUiQueuedInputSnapshot["mode"])
        : "follow_up",
      source: typeof item.source === "string"
          && sources.has(item.source as WebUiQueuedInputSnapshot["source"])
        ? (item.source as WebUiQueuedInputSnapshot["source"])
        : "api",
      text: safeWebText(item.text, 4_000),
      attachmentCount: Math.max(
        0,
        Math.min(
          4,
          Array.isArray(item.attachments)
            ? item.attachments.length
            : typeof item.attachmentCount === "number" && Number.isInteger(item.attachmentCount)
            ? item.attachmentCount
            : 0,
        ),
      ),
      createdAt: safeLabel(
        typeof item.createdAt === "string" ? item.createdAt : "",
        64,
      ),
    }))
    .filter((item) => item.id && item.text);
}

/** Bound and redact persisted diffs before they cross the browser boundary. */
export function summarizeWebUiReview(value: unknown) {
  const record = isRecord(value) ? value : {};
  const rawChanges = Array.isArray(record.fileChanges)
    ? record.fileChanges
    : [];
  const rawToolCalls = Array.isArray(record.toolCalls) ? record.toolCalls : [];
  const rawCheckpoints = Array.isArray(record.checkpoints)
    ? record.checkpoints
    : [];
  const rawVerification = Array.isArray(record.verification)
    ? record.verification
    : [];

  const fileChanges = rawChanges
    .filter(isRecord)
    .slice(-80)
    .reverse()
    .map((change) => ({
      id: safeLabel(typeof change.id === "string" ? change.id : "", 200),
      path: normalizeSafeWebUiPath(change.path) || "unknown",
      diff: redactSecrets(stripAnsi(String(change.diff || ""))).slice(
        0,
        100_000,
      ),
      createdAt: safeLabel(
        typeof change.createdAt === "string" ? change.createdAt : "",
        100,
      ),
    }))
    .filter((change) => change.id && change.path !== "unknown");

  const checkpoints = rawCheckpoints
    .filter(isRecord)
    .slice(-40)
    .reverse()
    .map((checkpoint) => ({
      id: safeLabel(
        typeof checkpoint.id === "string" ? checkpoint.id : "",
        200,
      ),
      timestamp: safeLabel(
        typeof checkpoint.timestamp === "string" ? checkpoint.timestamp : "",
        100,
      ),
      toolCallId: safeLabel(
        typeof checkpoint.toolCallId === "string" ? checkpoint.toolCallId : "",
        200,
      ),
      files: (Array.isArray(checkpoint.files) ? checkpoint.files : [])
        .map((path) => normalizeSafeWebUiPath(path))
        .filter((path): path is string => Boolean(path))
        .slice(0, 50),
    }))
    .filter((checkpoint) => checkpoint.id);

  const verification = rawVerification
    .filter(isRecord)
    .slice(-20)
    .reverse()
    .map((entry) => ({
      timestamp: safeLabel(
        typeof entry.timestamp === "string" ? entry.timestamp : "",
        100,
      ),
      success: typeof entry.success === "boolean" ? entry.success : undefined,
      detail: typeof entry.detail === "string"
        ? redactSecrets(stripAnsi(entry.detail)).slice(0, 2_000)
        : undefined,
    }));

  const toolCalls = rawToolCalls
    .filter(isRecord)
    .slice(-100)
    .reverse()
    .map((tool) => {
      const startedAt = safeLabel(
        typeof tool.startedAt === "string" ? tool.startedAt : "",
        100,
      );
      const endedAt = safeLabel(
        typeof tool.endedAt === "string" ? tool.endedAt : "",
        100,
      );
      const media = generatedMedia(tool);
      const startMs = Date.parse(startedAt);
      const endMs = Date.parse(endedAt);
      return {
        ...media,
        id: safeLabel(typeof tool.id === "string" ? tool.id : "", 200),
        name: safeLabel(
          typeof tool.toolName === "string" ? tool.toolName : "tool",
          200,
        ),
        risk: safeLabel(typeof tool.risk === "string" ? tool.risk : "", 40),
        decision: safeLabel(
          typeof tool.permissionDecision === "string"
            ? tool.permissionDecision
            : "",
          80,
        ),
        status: ["pending", "success", "failed", "denied"].includes(
            String(tool.status),
          )
          ? String(tool.status)
          : "failed",
        startedAt,
        endedAt,
        durationMs: Number.isFinite(startMs) && Number.isFinite(endMs)
          ? Math.max(0, endMs - startMs)
          : undefined,
      };
    })
    .filter((tool) => tool.id);

  return { fileChanges, toolCalls, checkpoints, verification };
}

/** Normalize a pending confirmation before exposing it to the browser. */
export function collectWebUiApproval(
  value: unknown,
): WebUiApprovalSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.id !== "string"
    || !["tool", "change", "action"].includes(String(value.kind))
  ) {
    return undefined;
  }
  const title = safeApprovalText(value.title, 200, false);
  const reason = safeApprovalText(value.reason, 1_500, false);
  if (!title || !reason) return undefined;
  return {
    id: safeApprovalText(value.id, 200, false),
    kind: value.kind as WebUiApprovalSnapshot["kind"],
    title,
    reason,
    preview: value.preview
      ? safeApprovalText(value.preview, 24_000, true)
      : undefined,
    toolCallId: value.toolCallId
      ? safeApprovalText(value.toolCallId, 200, false)
      : undefined,
    agentId: typeof value.agentId === "string"
        && /^agent_[a-z0-9-]+$/.test(value.agentId)
      ? value.agentId.slice(0, 128)
      : undefined,
    agentRole: value.agentRole
      ? safeApprovalText(value.agentRole, 80, false)
      : undefined,
    requestedAt: typeof value.requestedAt === "string"
      ? safeApprovalText(value.requestedAt, 100, false)
      : "",
  };
}

function safeApprovalText(
  value: unknown,
  maxLength: number,
  preserveLines: boolean,
): string {
  if (typeof value !== "string") return "";
  const safe = redactSecrets(stripAnsi(value)).replace(
    preserveLines
      ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
      : /[\u0000-\u001f\u007f]/g,
    " ",
  );
  return (preserveLines ? safe : safe.replace(/\s+/g, " "))
    .trim()
    .slice(0, maxLength);
}

function normalizeSessions(
  sessions: unknown,
  activeId: string,
  language: WebUiOptions["config"]["language"],
  projectArchivedAt?: string,
) {
  if (!Array.isArray(sessions)) return [];
  const records = sessions.filter(isRecord).filter(s => typeof s.id === "string" && s.id);
  const labels = new Map<unknown, string>();
  const unnamed = records.filter(session => {
    const title = typeof session.title === "string" ? session.title.trim() : "";
    if (isDefaultSessionTitle(title)) return true;
    labels.set(session.id, redactSecrets(title).slice(0, 160));
    return false;
  });
  // Allocate labels before sorting the active chat to the top or separating the archive.
  const creationTime = (session: Record<string, unknown>) =>
    typeof session.createdAt === "string" ? Date.parse(session.createdAt) || 0 : 0;
  unnamed.sort((a, b) =>
    creationTime(a) - creationTime(b) || String(a.id).localeCompare(String(b.id))
  );
  const base = { en: "Untitled chat", zh: "未命名对话", "zh-TW": "未命名對話" }[language];
  const taken = new Set(labels.values());
  let ordinal = 0;
  for (const session of unnamed) {
    let label = base;
    if (unnamed.length > 1 || taken.has(base)) {
      do {
        label = base + " " + ++ordinal;
      } while (taken.has(label));
    }
    labels.set(session.id, label);
  }
  return records.map((session) => ({
    id: String(session.id),
    title: labels.get(session.id)!,
    model: typeof session.model === "string" ? session.model : "",
    updatedAt: typeof session.updatedAt === "string"
      ? session.updatedAt
      : typeof session.createdAt === "string"
      ? session.createdAt
      : "",
    active: !projectArchivedAt && session.id === activeId,
    pinned: typeof session.pinnedAt === "string",
    pinnedAt: typeof session.pinnedAt === "string" ? session.pinnedAt : "",
    archived: !!projectArchivedAt || typeof session.archivedAt === "string",
    archivedAt: typeof session.archivedAt === "string"
      ? session.archivedAt
      : projectArchivedAt ?? "",
  }))
    .sort((left, right) => {
      if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
      if (left.pinned && right.pinned) {
        const pinDelta = Date.parse(right.pinnedAt || "") - Date.parse(left.pinnedAt || "");
        if (pinDelta !== 0 && Number.isFinite(pinDelta)) return pinDelta;
      }
      if (left.active !== right.active) return left.active ? -1 : 1;
      return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    });
}

/** Build the editable settings snapshot returned by `/api/settings`. */
export function collectWebUiSettings(options: WebUiOptions) {
  const { config } = options;
  const activeModel = getActiveModel(options);
  const snapshot = new ProviderProfileStore().read();
  const providers = listWebUiProviderProfiles(config);
  const media = mediaModelOptions(config, snapshot);
  const available = (item: { provider: string }) =>
    providers.some(profile => profile.id === item.provider && profile.hasKey);
  const profileCatalog = config.agents.enabled
    ? safeCall(() => discoverAgentProfiles(options.cwd, config.agents))
    : undefined;
  return {
    language: config.language,
    model: activeModel,
    imageModel: snapshot.imageModel
      ? {
        provider: redactSecrets(snapshot.imageModel.provider),
        model: redactSecrets(snapshot.imageModel.model),
      }
      : null,
    videoModel: snapshot.videoModel
      ? {
        provider: redactSecrets(snapshot.videoModel.provider),
        model: redactSecrets(snapshot.videoModel.model),
      }
      : null,
    mediaModelOptions: {
      image: media.image.filter(available),
      video: media.video.filter(available),
    },
    modelOptions: buildModelOptions(options, activeModel),
    agentProfile: config.agents.defaultProfile || "",
    agentProfileOptions: (profileCatalog?.profiles ?? []).map((profile) => ({
      id: profile.name,
      label: redactSecrets(profile.displayName || profile.name).slice(0, 120),
      description: redactSecrets(profile.description).slice(0, 300),
      source: profile.source,
      provider: profile.provider || "",
      model: profile.model || "",
      permissionMode: profile.permissionMode || "",
      isolation: profile.isolation,
      mcpServerCount: profile.mcpServers?.length ?? null,
      hookEvents: Object.keys(profile.hooks ?? {}),
    })),
    agentProfileDiagnostics: (profileCatalog?.diagnostics ?? [])
      .slice(0, 50)
      .map((diagnostic) => ({
        severity: diagnostic.severity,
        code: diagnostic.code,
        message: redactSecrets(diagnostic.message).slice(0, 1_000),
      })),
    permissionMode: config.permissions.mode,
    agentMaxIterations: config.agent.maxIterations,
    webSearchEnabled: config.tools.webSearch.enabled,
    webSearchProvider: resolveWebSearchProvider(config, options.workspaceMode ?? "task"),
    webSearchMaxResults: config.tools.webSearch.maxResults,
    skillsEnabled: config.skills.enabled,
    skillsActivation: config.skills.activation,
    skillsMaxActive: config.skills.maxActive,
    skillsDisabled: config.skills.disabled,
    providerProfiles: providers.map(profile => ({
      ...profile,
      modelOptions: (profile.hasKey || !profile.requiresApiKey) && config.providers[profile.id]
        ? buildModelOptions(options, undefined, profile.id)
        : [],
    })),
  };
}

/** Build a bounded, credential-safe skill inventory for the settings panel. */
export async function collectWebUiSkills(options: WebUiOptions) {
  const catalog = await discoverSkills(options.cwd, options.config.skills);
  catalog.diagnostics.push(
    ...(await validateSkillCatalogBundles(catalog.skills)),
  );
  const workflows = loadCustomCommands(
    options.cwd,
    BUILTIN_SLASH_COMMANDS,
  ).filter((command) => command.source === "project");
  const displayPath = (path: string) => {
    const projectRelative = relative(options.cwd, path).replace(/\\/g, "/");
    if (projectRelative && !projectRelative.startsWith("..")) {
      return projectRelative;
    }
    const file = path.replace(/\\/g, "/");
    return `…/${file.split("/").slice(-3).join("/")}`;
  };
  return {
    enabled: options.config.skills.enabled,
    activation: options.config.skills.activation,
    maxActive: options.config.skills.maxActive,
    disabledSkills: options.config.skills.disabled,
    totalSkills: catalog.skills.length,
    skillsTruncated: catalog.skills.length > 200,
    skills: catalog.skills.slice(0, 200).map((skill) => ({
      name: skill.name,
      displayName: redactSecrets(skill.displayName || skill.name).slice(0, 100),
      description: redactSecrets(skill.description).slice(0, 500),
      shortDescription: redactSecrets(
        skill.shortDescription || skill.description,
      ).slice(0, 200),
      defaultPrompt: skillInvocationPrompt(skill.name, skill.defaultPrompt),
      allowImplicitInvocation: skill.allowImplicitInvocation,
      reviewStatus: skill.reviewStatus,
      path: displayPath(skill.path),
      disabled: skill.disabled,
      truncated: skill.truncated,
      loadedBytes: skill.loadedBytes,
    })),
    diagnostics: catalog.diagnostics.slice(0, 50).map((diagnostic) => ({
      severity: diagnostic.severity,
      code: diagnostic.code,
      message: redactSecrets(diagnostic.message).slice(0, 1_000),
      path: displayPath(diagnostic.path),
    })),
    workflows: workflows.slice(0, 100).map((workflow) => ({
      stageCount: workflow.stages?.length ?? 0,
      ...summarizeWorkflowDependencies(
        workflow,
        catalog.skills,
        options.config.skills,
      ),
      name: workflow.name,
      description: redactSecrets(workflow.description).slice(0, 240),
      argumentHint: redactSecrets(workflow.argumentHint || "").slice(0, 160),
      path: displayPath(workflow.filePath),
    })),
  };
}

/** A one-click Skill action must retain explicit invocation in explicit-only mode. */
function skillInvocationPrompt(name: string, defaultPrompt?: string): string {
  const prompt = redactSecrets(defaultPrompt || "")
    .slice(0, 2_000)
    .trim();
  if (!prompt) return `$${name} `;
  return hasExplicitMarker(prompt, name) ? prompt : `$${name}\n${prompt}`;
}

function getActiveModel(options: WebUiOptions): string {
  return (
    safeCall(() => options.loop?.getModelOverride?.())
    || options.config.models.default
  );
}

// Keep the raw provider payload and any private fields out of status snapshots.
function activeModelSpecs(options: WebUiOptions, model: string) {
  const { config } = options;
  const caps = config.providers[config.provider.default]?.modelCapabilities?.[model];
  if (!caps) return;
  const capabilities: ModelSpecs = {
    maxContextTokens: caps.maxContextTokens,
    maxInputTokens: caps.maxInputTokens,
    maxOutputTokens: caps.maxOutputTokens,
    inputModalities: caps.inputModalities,
    outputModalities: caps.outputModalities,
    vision: caps.vision,
    toolCalls: caps.toolCalls,
    thinking: caps.thinking,
    webSearch: caps.webSearch,
    jsonMode: caps.jsonMode,
  };
  return Object.values(capabilities).some(Boolean) ? capabilities : undefined;
}

function buildModelOptions(
  options: WebUiOptions,
  activeModel: string | undefined,
  providerId = options.config.provider.default,
) {
  const { config } = options;
  const providerModels = getProviderModelCandidates(config, providerId);
  const pinned = safeCall(() => options.loop?.getModelOverride?.());
  const includeActiveModel = activeModel && (providerModels.includes(activeModel)
    || (!config.providers[providerId]?.oauth && !isOfficialDeepSeekProvider(config, providerId)
      && (!isCompatibleGateway(config, providerId) || pinned === activeModel)));
  const discovered = Array.from(
    new Set([...(includeActiveModel ? [activeModel] : []), ...providerModels]),
  )
    .map((model) => model?.trim())
    .filter((model): model is string => Boolean(model))
    .map((model) => ({ id: model, label: formatModelOptionLabel(model) }));
  if (options.workspaceMode === "chat" || !discovered.length) return discovered;
  const automatic = {
    id: "__auto__",
    label: isOfficialDeepSeekProvider(config, providerId)
      ? "Auto · " + providerModels.join(" / ")
      : "Auto",
  };
  return includeActiveModel && pinned
    ? [discovered[0], automatic, ...discovered.slice(1)]
    : [automatic, ...discovered];
}

/** Read optional loop state while a session is being initialized or replaced. */
export function safeCall<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
