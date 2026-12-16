import { isFullAccessEnabled, type CoBunConfig } from "@cobun-oven/config";
import type { PermissionDecision } from "./types.js";
import type { ToolRisk } from "@cobun-oven/shared";
import { classifyOperation } from "./ToolOperation.js";
import { PathPolicy } from "./PathPolicy.js";

export { extractPatchTargetPaths } from "./ToolOperation.js";

/** Compose capability limits before deciding whether a user may grant an exception. */
export class PermissionEngine {
  private readonly paths: PathPolicy;

  constructor(private readonly config: CoBunConfig, workspaceRoot?: string) {
    this.paths = new PathPolicy(workspaceRoot);
  }

  /** Replace validated skill roots for this turn. */
  public setTrustedRoots(roots: string[]): void {
    this.paths.setTrustedRoots(roots);
  }

  /** Evaluate the normalized arguments against the current configuration and filesystem. */
  public evaluate(name: string, args: unknown, declaredRisk?: ToolRisk): PermissionDecision {
    const op = classifyOperation(name, args, declaredRisk);
    const { risk } = op;
    const permissions = this.config.permissions;
    const { mode } = permissions;
    const deny = (reason: string): PermissionDecision => ({ action: "deny", risk, reason });
    const ask = (reason: string): PermissionDecision => ({ action: "ask", risk, reason });
    if (op.planUpdate)
      return {
        action: "allow",
        risk: "write",
        reason: "Updating the current chat plan does not modify project files.",
      };
    const submitMedia = (name === "generate_video" || name === "generate_image")
      && typeof args === "object" && args !== null
      && "prompt" in args;
    if (isFullAccessEnabled(this.config) && !submitMedia)
      return { action: "allow", risk, reason: "Allowed by Full Access." };
    if (op.read && !permissions.allowRead)
      return deny("Read operations are disabled by configuration.");
    if (mode === "plan" && risk !== "read")
      return deny(`Action requires "${risk}" permission, which is blocked under plan mode.`);
    if (risk === "dangerous" && permissions.blockDangerousCommands)
      return deny(`Dangerous operation "${name}" is blocked by configuration.`);
    if (mode === "strict" && op.network)
      return deny(`Network operations ("${name}") are blocked under strict mode.`);

    const pathDecision = this.paths.evaluate(op, permissions);
    if (pathDecision) return pathDecision;
    if (submitMedia)
      return ask(
        "Send this prompt to the configured media service? Additional charges may apply.",
      );
    if (op.write && permissions.requireApprovalForWrite)
      return ask("Write approval is required by configuration.");
    if (op.execute && permissions.requireApprovalForBash)
      return ask("Command execution approval is required by configuration.");
    if (risk === "read") return { action: "allow", reason: "Read operations are allowed.", risk };
    if (mode === "auto")
      return { action: "allow", risk, reason: "Automatically allowed under auto mode." };
    if (mode === "strict")
      return ask("Strict mode requires confirmation for all write and execution operations.");
    return ask(`Normal mode requires user confirmation for "${name}" (${risk}).`);
  }
}

/** A prior approval covers only an unchanged prompt, never a new restriction. */
export function assertPermissionCurrent(
  previous: PermissionDecision,
  current: PermissionDecision,
): void {
  if (
    current.action === "deny" || current.action !== previous.action
    || current.risk !== previous.risk
    || current.reason !== previous.reason
  ) {
    throw new Error("Permission changed before execution. " + current.reason);
  }
}
