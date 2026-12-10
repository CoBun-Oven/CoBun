import { z } from "zod";
import type { DaemonTaskRunner } from "@cobun-oven/daemon";
import {
  spawnTaskProcess,
  buildInheritedChildEnvironment,
  redactSecrets,
} from "@cobun-oven/shared";

const MAX_LINE_BYTES = 1024 * 1024;
const EventSchema = z.object({
  type: z.string().min(1),
  payload: z.record(z.string(), z.unknown()).optional(),
});
const ResultSchema = z.object({
  status: z.enum(["completed", "failed", "aborted"]),
  sessionId: z.string().min(1).max(200).optional(),
});

/** Run an isolated CLI child and finish only after its JSONL output closes. */
export function createCliDaemonRunner(entry = process.argv[1]): DaemonTaskRunner {
  return {
    async run(task, emit, signal) {
      if (signal.aborted) return { state: "aborted", error: "Daemon task canceled." };
      if (!entry)
        return { state: "failed", error: "CoBun daemon cannot locate the CLI entry point." };
      const args = [entry, "exec", "--jsonl"];
      if (task.options.provider) args.push("--provider", task.options.provider);
      if (task.options.model) args.push("--model", task.options.model);
      if (task.options.agentProfile) args.push("--agent-profile", task.options.agentProfile);
      const resume = task.options.resumeSessionId || task.sessionId;
      if (resume) args.push("--resume", resume);
      if (task.options.fullAccess) args.push("--yes");
      args.push("--", task.prompt);

      const child = spawnTaskProcess(process.execPath, args, {
        cwd: task.cwd,
        env: buildInheritedChildEnvironment(),
      });
      child.stdin.end();
      let terminal: z.infer<typeof ResultSchema> | undefined;
      let diagnostic = "";
      let partial = "";
      let partialBytes = 0;
      let skipping = false;

      const consume = (line: string) => {
        try {
          const event = EventSchema.safeParse(JSON.parse(line));
          if (!event.success) return;
          const payload = event.data.payload ?? {};
          if (event.data.type === "agent_completed") {
            const result = ResultSchema.safeParse(payload.result);
            if (result.success) terminal = result.data;
          }
          emit(event.data.type, payload);
        } catch { /* Ignore malformed child noise; only structured events are forwarded. */ }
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
      const abort = () => {
        if (child.connected) child.send("stop", () => {});
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        const exitCode = await new Promise<number>(resolve =>
          child.once("close", (code) => resolve(code !== null && code >= 0 ? code : 1))
        );
        if (!skipping && partial) consume(partial);
        if (signal.aborted) return { state: "aborted", exitCode, error: "Daemon task canceled." };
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
