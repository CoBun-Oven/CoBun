import { boundedTaskArgs } from "../BoundedTask.js";
import { SessionIdSchema } from "@cobun-oven/session";
import { z } from "zod";
import type { DaemonTaskRunner } from "@cobun-oven/daemon";
import {
  spawnTaskProcess,
  buildInheritedChildEnvironment,
  redactSecrets,
} from "@cobun-oven/shared";

const MAX_LINE_BYTES = 1024 * 1024;
const EventSchema = z.object({
  type: z.string().regex(/^[a-z][a-z0-9_:-]{0,127}$/i),
  payload: z.record(z.string(), z.unknown()).optional(),
});
const ResultSchema = z.object({
  status: z.enum(["completed", "failed", "aborted"]),
  sessionId: z.string().min(1).max(200).optional(),
});

/** Run an isolated CLI child and finish only after its JSONL output closes. */
export function createCliDaemonRunner(entry = process.argv[1]): DaemonTaskRunner {
  return {
    async run(task, emit, signal, executionTicket) {
      if (signal.aborted) return { state: "aborted", error: "Daemon task canceled." };
      if (!entry)
        return { state: "failed", error: "CoBun daemon cannot locate the CLI entry point." };
      const args = [entry, "exec", "--jsonl"];
      if (task.options.inspectionBudgetUsd !== undefined) {
        args.push(...boundedTaskArgs(task.options.inspectionBudgetUsd));
      }
      if (task.options.provider) args.push("--provider", task.options.provider);
      if (task.options.model) args.push("--model", task.options.model);
      if (task.options.agentProfile) args.push("--agent-profile", task.options.agentProfile);
      const resume = task.sessionId || task.options.resumeSessionId;
      if (resume) args.push("--resume", resume);
      if (task.options.fullAccess) args.push("--yes");
      if (task.sessionId && task.sessionInstructionId)
        args.push("--resume-instruction", task.sessionInstructionId);
      else if (task.options.inspectionBudgetUsd !== undefined) args.push("-");
      else args.push("--", task.prompt);

      const child = spawnTaskProcess(process.execPath, args, {
        cwd: task.cwd,
        env: buildInheritedChildEnvironment(),
        executionTicket,
      });
      child.stdin.on("error", () => {/* The runner checks the terminal result below. */});
      child.stdin.end(task.options.inspectionBudgetUsd !== undefined ? task.prompt : undefined);
      let terminal: z.infer<typeof ResultSchema> | undefined;
      let rootSessionId: string | undefined;
      let diagnostic = "";
      let partial = "";
      let partialBytes = 0;
      let skipping = false;

      const abort = () => {
        if (child.connected) child.send("stop", () => {});
      };
      let deliveryError: string | undefined;
      const consume = (line: string) => {
        if (deliveryError) return;
        let input: unknown;
        try {
          input = JSON.parse(line);
        } catch {
          return;
        }
        const event = EventSchema.safeParse(input);
        if (!event.success) return;
        const payload = event.data.payload ?? {};
        let startedSession: string | undefined;
        if (event.data.type === "agent_start" && !rootSessionId) {
          startedSession = SessionIdSchema.safeParse(payload.taskId).data;
          rootSessionId = startedSession;
        }
        if (
          event.data.type === "agent_completed"
          && (!rootSessionId || payload.taskId === rootSessionId)
        ) {
          const result = ResultSchema.safeParse(payload.result);
          if (result.success) terminal = result.data;
        }
        try {
          emit(event.data.type, payload, startedSession);
        } catch (error) {
          deliveryError = redactSecrets("Could not deliver the daemon task event: " + String(error))
            .slice(0, 4000);
          abort();
        }
      };
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        const parts = chunk.split("\n");
        for (const [index, part] of parts.entries()) {
          if (!skipping) {
            partialBytes += Buffer.byteLength(part);
            if (partialBytes <= MAX_LINE_BYTES) partial += part;
            else {
              partial = "";
              skipping = true;
            }
          }
          if (index < parts.length - 1) {
            if (!skipping && partial) consume(partial);
            partial = "";
            partialBytes = 0;
            skipping = false;
          }
        }
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        diagnostic = (diagnostic + chunk).slice(-16000);
      });
      child.once("error", error => {
        diagnostic = error.message;
      });
      signal.addEventListener("abort", abort, { once: true });
      try {
        const exitCode = await new Promise<number>(resolve =>
          child.once("close", (code) => resolve(code !== null && code >= 0 ? code : 1))
        );
        if (!skipping && partial) consume(partial);
        if (signal.aborted) return { state: "aborted", exitCode, error: "Daemon task canceled." };
        if (deliveryError) return { state: "failed", exitCode, error: deliveryError };
        if (exitCode === 0 && terminal?.status === "completed")
          return { state: "completed", exitCode, sessionId: terminal.sessionId };
        return {
          state: terminal?.status === "aborted" ? "aborted" : "failed",
          exitCode,
          sessionId: terminal?.sessionId,
          error: redactSecrets(diagnostic || `CoBun child exited with code ${exitCode}.`).slice(
            0,
            4000,
          ),
        };
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
  };
}
