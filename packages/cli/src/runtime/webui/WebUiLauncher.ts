import { connectTaskWorker } from "../desktop/TaskWorker.js";
import { movedFrom } from "../ProjectConversation.js";
import { refreshCatalog } from "../RefreshCatalog.js";
import { createHash } from "node:crypto";
import picocolors from "picocolors";
import { eventBus, inspectAgentRecovery, latestTaskRoot, type AgentLoop } from "@cobun-oven/core";
import { type CoBunConfig } from "@cobun-oven/config";
import type { LocalRuntimeState } from "../LocalRuntimeState.js";
import { agentRunRevision, AgentRunStore, ProjectRegistry } from "@cobun-oven/session";
import { openAuthenticatedWebUi } from "./WebUiBrowserLauncher.js";
import { createWebUiLaunchNotice } from "./WebUiLaunchNotice.js";
import type { WebUiHandle, WebUiOptions } from "./WebUiContracts.js";
import { parseWebUiArgs, startCoBunWebUi, updateCoBunWebUiOptions } from "./WebUiServer.js";

/** Keep one lightweight history index for the lifetime of this Task host. */
export function createWebAgentRuns(cwd: string, loop: AgentLoop, config: CoBunConfig) {
  const runs = new AgentRunStore(cwd);
  return {
    recoverAgentRuns: () => {
      runs.initialize();
      return runs.recoverInterruptedRuns();
    },
    getAgentRuns: () => {
      const sessionId = loop.getSessionId();
      const root = latestTaskRoot(loop.getHistory())?.metadata;
      const turnId = root?.teamTurnId ?? root?.queueId;
      const resumeRunId = root?.resumeRunId;
      return runs.listSessionRuns({
        sessionId,
        turnId: typeof turnId === "string" ? turnId : undefined,
        resumeRunId: typeof resumeRunId === "string" ? resumeRunId : undefined,
      })
        .map(run => ({
          ...run,
          recoveryVersion: run.status === "failed" || run.status === "aborted"
            ? agentRunRevision(run)
            : undefined,
          agents: run.agents.map(agent => ({
            ...agent,
            recoveryBlocked: inspectAgentRecovery(
              cwd,
              run,
              agent,
              loop.getProvider().id,
              config.budgetLimit,
            ),
          })),
          projectOnly: !run.source,
          current: !!run.source && (run.source.turnId === turnId || resumeRunId === run.id),
        }));
    },
  };
}

export interface WebUiLauncherRuntime {
  cwd: string;
  config: CoBunConfig;
  loop: AgentLoop;
  rawArgs: string;
  env?: NodeJS.ProcessEnv;
  connected?: boolean;
  sendIpc?: (message: { type: string; url: string; movedFrom?: string }) => void;
  readyMessageType: string;
  getLocalState: () => LocalRuntimeState;
  saveLocalState: (state: LocalRuntimeState) => void;
  openProjectHandler: WebUiOptions["openProject"];
  onProjectHandoff?: WebUiOptions["onProjectHandoff"];
  createChatOptions: (shared: {
    port?: number;
    allowProjects: boolean;
    openProject: WebUiOptions["openProject"];
    onProjectHandoff?: WebUiOptions["onProjectHandoff"];
    switchWorkspaceMode: WebUiOptions["switchWorkspaceMode"];
  }) => WebUiOptions;
  taskHandlers: Pick<
    WebUiOptions,
    | "submitPrompt"
    | "updateInputQueue"
    | "maintainRuntime"
    | "startTask"
    | "cancelPrompt"
    | "updateSettings"
    | "activateProvider"
    | "updateSession"
    | "updateReview"
    | "canControlAgent"
    | "controlAgent"
    | "getPendingApproval"
    | "respondToApproval"
  >;
  refreshProviderModels: (providerId: string) => void;
  showNotice: (notice: ReturnType<typeof createWebUiLaunchNotice>) => void;
  printOutput: (line: string) => void;
  // Injectable overrides for isolated launcher unit tests.
  startServer?: typeof startCoBunWebUi;
  updateServerOptions?: typeof updateCoBunWebUiOptions;
  openDefaultBrowser?: typeof openAuthenticatedWebUi;
}

/**
 * Single authoritative owner for starting CoBun Web UI from CLI/interactive sessions:
 * resolves preferred origin port, registers Task/Chat handlers, persists port hints,
 * announces readiness over IPC/TUI/events, and honors explicit-only browser flags.
 */
export async function launchWorkspaceWebUi(runtime: WebUiLauncherRuntime): Promise<void> {
  const isZh = runtime.config.language !== "en";
  const { port, open, browser } = parseWebUiArgs(runtime.rawArgs, runtime.env ?? process.env);
  const startServer = runtime.startServer ?? startCoBunWebUi;
  const updateOptions = runtime.updateServerOptions ?? updateCoBunWebUiOptions;
  const openDefault = runtime.openDefaultBrowser ?? openAuthenticatedWebUi;
  const isConnected = runtime.connected ?? Boolean(process.connected);

  const worker = connectTaskWorker(runtime.onProjectHandoff);
  try {
    const savedState = runtime.getLocalState();
    const savedPort = savedState.webUiPort;
    // Keep Safari's origin (and its chat drafts) when returning to a project.
    const preferredPort = savedPort ?? (isConnected
      ? 16000 + createHash("sha256").update(runtime.cwd).digest().readUInt16BE() % 32000
      : undefined);
    let chatOptions: WebUiOptions | undefined;

    const switchWorkspaceMode: NonNullable<WebUiOptions["switchWorkspaceMode"]> = async (
      mode: "chat" | "task",
    ) => {
      if (mode === "chat") {
        chatOptions ??= runtime.createChatOptions({
          port,
          allowProjects: true,
          openProject: runtime.openProjectHandler,
          onProjectHandoff: runtime.onProjectHandoff,
          switchWorkspaceMode,
        });
        chatOptions.returnTaskPath = runtime.cwd;
        chatOptions.config.language = taskOptions.config.language;
        updateOptions(chatOptions);
        return { ok: true };
      }
      if (chatOptions) taskOptions.config.language = chatOptions.config.language;
      updateOptions(taskOptions);
      return { ok: true };
    };

    const taskOptions: WebUiOptions = {
      cwd: runtime.cwd,
      config: runtime.config,
      loop: runtime.loop,
      publishDraft: () => runtime.loop.publishDraft(),
      workspaceMode: "task",
      refreshCatalog: id => refreshCatalog(runtime.config, id),
      port,
      preferredPort,
      getProjects: () => new ProjectRegistry().list({ includeArchived: true }),
      ...createWebAgentRuns(runtime.cwd, runtime.loop, runtime.config),
      ...runtime.taskHandlers,
      exportTrace: (includeHistory) => runtime.loop.exportSessionTrace(includeHistory),
      onProjectHandoff: runtime.onProjectHandoff,
      openProject: runtime.openProjectHandler,
      switchWorkspaceMode: worker ? undefined : switchWorkspaceMode,
      channel: worker?.channel,
      invalidateSkills: () => runtime.loop.invalidateSkillsCache(),
    };

    const handle: WebUiHandle = worker
      ? await worker.start(taskOptions)
      : await startServer(taskOptions);
    if (!worker && handle.port >= 1024) {
      const used = new Set(savedState.webUiPorts ?? []);
      if (savedPort) used.add(savedPort);
      const preferred = port !== undefined || !savedPort ? handle.port : savedPort;
      if (!savedState.webUiPorts?.includes(handle.port) || savedPort !== preferred) {
        used.add(handle.port);
        runtime.saveLocalState({ webUiPort: preferred, webUiPorts: [...used] });
      }
    }

    if (worker) worker.ready(movedFrom(runtime.loop));
    else if (runtime.sendIpc && isConnected) {
      try {
        runtime.sendIpc({
          type: runtime.readyMessageType,
          ...(movedFrom(runtime.loop) ? { movedFrom: movedFrom(runtime.loop) } : {}),
          url: handle.url,
        });
      } catch {
        // The parent may disconnect after its startup timeout.
      }
    }

    const notice = createWebUiLaunchNotice(handle.url, isZh);
    runtime.showNotice(notice);
    eventBus.emitEvent("info", {
      message: notice.eventMessage,
    });
    // Model discovery is useful for browser selectors, but must never delay startup.
    runtime.refreshProviderModels(runtime.config.provider.default);

    if (open && browser) {
      try {
        await handle.openBrowser?.();
      } catch (browserError: unknown) {
        const reason = browserError instanceof Error
          ? browserError.message
          : String(browserError);
        runtime.printOutput(
          picocolors.yellow(
            isZh
              ? `⚠ 无法打开 CoBun 浏览器（${reason}），改为尝试打开默认浏览器。`
              : `⚠ Could not open CoBun Browser (${reason}); falling back to the workspace link.`,
          ),
        );
        await openDefault(handle.url);
      }
    } else if (open && !(await openDefault(handle.url))) {
      runtime.printOutput(
        isZh
          ? picocolors.yellow(
            "⚠ 未能自动打开浏览器。请使用上面的工作区链接。",
          )
          : picocolors.yellow(
            "⚠ Could not start the browser. Open the workspace link above.",
          ),
      );
    }
  } catch (error: unknown) {
    if (worker) throw error;
    const message = error instanceof Error ? error.message : String(error);
    runtime.printOutput(
      isZh
        ? picocolors.red(`✖ 无法启动 CoBun Web UI: ${message}`)
        : picocolors.red(`✖ Failed to start CoBun Web UI: ${message}`),
    );
  }
}
