import { agentOwnershipScopeContains } from "./AgentOwnership.js";
import { PermissionEngine } from "@cobun-oven/permissions";
import { compileProtectedPaths, WorkspaceCommandFence } from "@cobun-oven/shared";
import { BackgroundTaskRuntime, isToolEnabled } from "@cobun-oven/tools";
import type { CoBunConfig } from "@cobun-oven/config";
import type { UserInteraction } from "../AgentLoop.js";
import { executeProjectCommand, ProjectCheckFailed } from "../ProjectCommandExecutor.js";
import { VerificationContractManager } from "../../verification/VerificationContractManager.js";
import { VerificationWorkspace } from "../../verification/VerificationWorkspace.js";

/** Pin the parent's policy before dispatch. The candidate cannot provide its own acceptance rules. */
export class IntegrationReview {
  private readonly workspace = new VerificationWorkspace();
  private readonly contract: VerificationContractManager;
  private readonly sessionId = "multi-agent-session";
  constructor(
    private readonly root: string,
    private readonly config: CoBunConfig,
    private readonly interaction: UserInteraction,
    private readonly signal: AbortSignal,
    private readonly commandsAllowed: boolean,
  ) {
    this.contract = new VerificationContractManager(
      root,
      this.sessionId,
      undefined,
      config.security.trustProjectExecutables,
      config.tools.bash.timeoutMs,
    );
  }

  private requireSuite = false;
  initialize(mission?: string): void {
    this.contract.initialize();
    this.requireSuite = !!mission;
    if (
      this.requireSuite
      && (!this.commandsAllowed || !isToolEnabled("run_tests", this.config)
        || !this.forChanges(this.root, []).hasVerificationSuite())
    )
      throw Error(
        "Missions need trusted executable checks. Configure .cobun/verification.json and allow verification tools first.",
      );
  }

  private forChanges(cwd: string, changes: readonly string[]) {
    return this.contract.forIntegration(
      cwd,
      changes,
      this.config.context.autoRepair ? this.config.context.testCommands : [],
    );
  }

  assertSelectable(files: readonly string[]): void {
    const blocked = compileProtectedPaths(this.config.permissions.protectedPaths);
    if (files.some(file => blocked(file))) throw Error("The selection contains a protected file.");
  }

  /** Recheck project-level requirements against the combined result before requesting reviews. */
  async begin(
    cwd: string,
    changes?: readonly string[],
    assignments?: readonly (readonly string[])[],
  ): Promise<
    { error: string; repairable?: boolean } | {
      confirm: () => Promise<string | undefined>;
      integrationChecks: boolean;
      deliveryDigest?: () => Promise<string>;
    }
  > {
    const scopes = assignments?.flat();
    if (
      changes && scopes
      && (!changes.length
        || assignments?.some(group =>
          !changes.some(file => group.some(scope => agentOwnershipScopeContains(scope, file)))
        )
        || changes.some(file => !scopes.some(scope => agentOwnershipScopeContains(scope, file))))
    ) return { error: "The combined writer delta is incomplete or outside the approved plan." };
    const contract = changes && this.forChanges(cwd, changes);
    if (this.requireSuite && !contract?.hasVerificationSuite())
      return { error: "Mission verification was unavailable." };
    const required = contract?.requiredFiles ?? [];
    const capture = () => this.workspace.capture(cwd, [], this.signal, required);
    const before = await this.workspace.capture(
      cwd,
      [],
      this.signal,
      required,
      undefined,
      this.requireSuite,
    );
    if ("error" in before) return before;
    const confirm = async () => {
      const after = await capture();
      if (
        "error" in after || after.digest !== before.digest
        || after.outputsDigest !== before.outputsDigest
      )
        return "Workspace changed or could not be checked during review. The review is stale and cannot authorize a merge.";
    };
    if (contract?.hasContract()) {
      const runtime = new BackgroundTaskRuntime({
        ...this.config.tools.backgroundTasks,
        workspaceRoot: cwd,
        workspaceFence: new WorkspaceCommandFence(cwd),
      });
      let failedCheck = false;
      const permissions = new PermissionEngine(this.config, cwd);
      try {
        const result = await contract.runVerification(
          async request => {
            if (!this.commandsAllowed || !isToolEnabled("run_tests", this.config))
              throw Error("The current profile cannot run integration checks.");
            const changed = await confirm();
            if (changed) throw Error(changed);
            return executeProjectCommand({
              cwd,
              config: this.config,
              sessionId: this.sessionId,
              interaction: this.interaction,
              runtime,
              permissions,
              signal: this.signal,
            }, request).catch(error => {
              failedCheck = error instanceof ProjectCheckFailed;
              throw error;
            });
          },
          this.signal,
          confirm,
        );
        if (!result.success) {
          const repairable = failedCheck && !this.signal.aborted && !(await confirm());
          return { error: result.error || "Integrated verification failed.", repairable };
        }
      } finally {
        await runtime.dispose();
      }
    }
    return {
      confirm,
      integrationChecks: !!contract?.hasContract(),
      ...(this.requireSuite
        ? {
          deliveryDigest: async () => {
            // Bind the receipt to exact destination bytes, only after proving the checkout
            // matches the reviewed tree. Keep all pre-merge drift checks byte-exact.
            const result = await new VerificationWorkspace().capture(
              this.root,
              [],
              this.signal,
              [],
              undefined,
              true,
            );
            if (
              "error" in result || !result.checkoutDigest
              || result.checkoutDigest !== before.checkoutDigest
            )
              throw Error(
                "Merged files could not be matched to the reviewed checkout. Inspect the changes before continuing.",
              );
            return result.digest;
          },
        }
        : {}),
    };
  }
}
