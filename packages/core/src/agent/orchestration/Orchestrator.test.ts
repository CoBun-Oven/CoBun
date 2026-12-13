import { ProjectMemoryStore } from "../../memory/ProjectMemoryStore.js";
import { collectAcceptanceEvidence } from "../../evaluation/AcceptanceEvidence.js";
import {
  describe,
  it,
  expect,
  mockTools as vi,
  beforeEach,
  afterEach,
} from "../../../../../scripts/testing/support.mjs";
import { Orchestrator } from "./Orchestrator.js";
import { AgentProfileSchema, DEFAULT_CONFIG, type CoBunConfig } from "@cobun-oven/config";
import { ModelProvider } from "@cobun-oven/model-providers";
import fs from "fs";
import path from "path";
import os from "os";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { McpRuntimeManager } from "../McpRuntimeManager.js";
import { AgentRunTracker } from "./AgentRunTracker.js";
import { AgentRunStore } from "@cobun-oven/session";

// Worktree and process setup can slow down substantially while the full
// Windows suite is running many filesystem-heavy workers in parallel.
const ORCHESTRATOR_TEST_TIMEOUT_MS = 60_000;
const REVIEWER_CONCURRENCY_BARRIER_MS = 15_000;

describe("Orchestrator Multi-Agent Flow", () => {
  let testCwd: string;

  const dummyConfig: CoBunConfig = {
    ...DEFAULT_CONFIG,
    name: "test",
    provider: { default: "openai" },
    models: {
      default: "gpt-4",
      planner: "planner-model",
      coder: "coder-model",
      reviewer: "reviewer-model",
      fast: "fast-model",
      summarizer: "fast-model",
      embedding: "text-embedding-3-small",
    },
    providers: { openai: { type: "openai", apiKey: "test" } },
    permissions: {
      ...DEFAULT_CONFIG.permissions,
      mode: "auto",
      allowRead: true,
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
      blockDangerousCommands: false,
      protectSecrets: false,
      protectedPaths: [],
    },
    context: {
      ...DEFAULT_CONFIG.context,
      maxFilesToIndex: 10,
      maxFileSizeKb: 10,
      ignore: [],
      autoCompact: false,
      compactThreshold: 0.75,
    },
    tools: {
      ...DEFAULT_CONFIG.tools,
      bash: {
        ...DEFAULT_CONFIG.tools.bash,
        enabled: false,
        timeoutMs: 1000,
      },
      webSearch: { ...DEFAULT_CONFIG.tools.webSearch, enabled: false },
      mcp: { ...DEFAULT_CONFIG.tools.mcp, enabled: false },
    },
    mcpServers: {},
    hooks: {},
    session: { store: "jsonl", path: ".cobun/test-sessions" },
  };

  const dummyInteraction = {
    askApproval: async () => true,
    showText: () => {},
    showDiff: () => {},
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    testCwd = path.join(
      os.tmpdir(),
      `cobun-orchestrator-test-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    );
    fs.mkdirSync(testCwd, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(testCwd)) {
      try {
        fs.rmSync(testCwd, { recursive: true, force: true });
      } catch {}
    }
  });

  it("rejects missing worktree isolation before spending planner budget", async () => {
    vi.spyOn(WorktreeManager.prototype, "isGitRepo").mockReturnValue(false);
    const chat = vi.fn();
    const team = new Orchestrator(
      testCwd,
      dummyConfig,
      { id: "openai", chat } as unknown as ModelProvider,
      "Require isolation",
      dummyInteraction,
      AgentProfileSchema.parse({ name: "isolated", isolation: "worktree" }),
    );
    await expect(team.run()).resolves.toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("isolated Git") },
    });
    expect(chat).not.toHaveBeenCalled();
  });

  it("allows one run only and dispatches nothing after early cancellation", async () => {
    const orchestrator = new Orchestrator(
      testCwd,
      dummyConfig,
      { id: "openai" } as ModelProvider,
      "cancel",
      dummyInteraction,
    );
    orchestrator.abort("immediate");
    await expect(orchestrator.run()).resolves.toMatchObject({ status: "aborted" });
    await expect(orchestrator.run()).rejects.toThrow("only run once");
  });

  it(
    "persists shared reservations before each paid child request and retains settled usage",
    async () => {
      vi.spyOn(WorktreeManager.prototype, "isGitRepo").mockReturnValue(false);
      new ProjectMemoryStore(testCwd).add("hidden preference");
      let requests = 0;
      const provider: ModelProvider = {
        id: "openai",
        type: "openai",
        capabilities: {
          streaming: true,
          toolCalls: true,
          jsonMode: true,
          thinking: false,
          vision: false,
          promptCaching: false,
        },
        async *chat(input) {
          requests++;
          expect(JSON.stringify(input.messages)).not.toContain("hidden preference");
          if (input.model !== "planner-model")
            expect(JSON.stringify(input.messages)).toContain(
              "Review the existing workspace without editing files",
            );
          const run = new AgentRunStore(testCwd).listRuns(1)[0];
          expect(run.usage?.pendingCostEstimate).toBeGreaterThan(0);
          expect(
            (run.usage?.totalCostEstimate ?? 0)
              + (run.usage?.pendingCostEstimate ?? 0),
          ).toBeLessThanOrEqual(10);
          yield {
            type: "text_delta",
            text: input.model === "reviewer-model"
              ? '{"verdict":"approved","feedback":""}'
              : "No source changes needed.",
          };
          yield {
            type: "usage",
            usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
          };
          yield { type: "done" };
        },
      };
      const outcome = await new Orchestrator(
        testCwd,
        {
          ...dummyConfig,
          budgetLimit: 10,
          pricing: Object.fromEntries(
            Object.values(dummyConfig.models).map((model) => [
              model,
              { inputCostPer1M: 1, outputCostPer1M: 1 },
            ]),
          ),
        },
        provider,
        "Review the existing workspace without editing files",
        dummyInteraction,
        AgentProfileSchema.parse({ name: "private", memory: "none" }),
      ).run();
      expect(outcome.status).toBe("completed");
      expect(requests).toBeGreaterThanOrEqual(3);
      const run = new AgentRunStore(testCwd).listRuns(1)[0];
      expect(run.usage?.pendingCostEstimate).toBeCloseTo(0);
      expect(run.usage?.totalInputTokens).toBe(requests * 100);
      expect(run.costUsd).toBeCloseTo(requests * 0.00015);
      expect(outcome.agentRunId).toBe(run.id);
      const evidence = collectAcceptanceEvidence(testCwd, "multi", outcome);
      expect(evidence.usage?.costUsd).toBeCloseTo(run.costUsd);
      expect(evidence.usage?.inputTokens).toBe(requests * 100);
      expect(evidence.reliability.modelTurns).toBe(requests);
      expect(evidence.reliability.verificationHistory).toBeUndefined();
    },
    ORCHESTRATOR_TEST_TIMEOUT_MS,
  );

  it(
    "should run the Planner, Coder, and Reviewer flow using Git worktrees when Git is available",
    async () => {
      new ProjectMemoryStore(testCwd).add("Project rule for every isolated worker");
      let plannerCalled = false;
      let coderCalled = false;
      let reviewerCalled = false;
      let activeReviewers = 0;
      let maxActiveReviewers = 0;
      let releaseReviewers: (() => void) | undefined;
      const bothReviewersStarted = new Promise<void>((resolve) => {
        releaseReviewers = resolve;
      });

      const mockProvider: ModelProvider = {
        id: "openai",
        chat: (params: any) => {
          return (async function*() {
            const names = params.tools?.map((tool: { name: string }) => tool.name);
            expect(names).toContain("find_symbol_references");
            expect(names).toContain("search_symbols");
            expect(JSON.stringify(params.messages)).toContain(
              "Project rule for every isolated worker",
            );
            if (params.model === "planner-model") {
              plannerCalled = true;
              yield {
                type: "text_delta" as const,
                text: "Plan: Add a new test file.",
              };
            } else if (params.model === "coder-model") {
              coderCalled = true;
              yield { type: "text_delta" as const, text: "Coder finished." };
            } else if (params.model === "reviewer-model") {
              reviewerCalled = true;
              activeReviewers += 1;
              maxActiveReviewers = Math.max(
                maxActiveReviewers,
                activeReviewers,
              );
              if (activeReviewers === 2) releaseReviewers?.();
              let barrierTimeout: ReturnType<typeof setTimeout> | undefined;
              try {
                await Promise.race([
                  bothReviewersStarted,
                  new Promise<never>(
                    (_resolve, reject) => (barrierTimeout = setTimeout(
                      () =>
                        reject(
                          new Error(
                            "The second reviewer did not reach the concurrency barrier.",
                          ),
                        ),
                      REVIEWER_CONCURRENCY_BARRIER_MS,
                    )),
                  ),
                ]);
                yield {
                  type: "text_delta" as const,
                  text: '{"verdict":"approved","feedback":""}',
                };
              } finally {
                if (barrierTimeout) clearTimeout(barrierTimeout);
                activeReviewers -= 1;
              }
            }
            yield { type: "done" as const };
          })();
        },
      } as any;

      const isGitRepoSpy = vi
        .spyOn(WorktreeManager.prototype, "isGitRepo")
        .mockReturnValue(true);

      const createWorktreeSpy = vi
        .spyOn(WorktreeManager.prototype, "createWorktree")
        .mockImplementation((subagentId) => {
          const worktreePath = path.join(
            testCwd,
            ".cobun",
            "worktrees",
            subagentId,
          );
          fs.mkdirSync(worktreePath, { recursive: true });
          return {
            path: worktreePath,
            branchName: `mock-branch-${subagentId}`,
          };
        });

      const mergeAndCleanupSpy = vi
        .spyOn(WorktreeManager.prototype, "mergeAndCleanup")
        .mockReturnValue({ success: true });
      const mcpStartSpy = vi.spyOn(McpRuntimeManager.prototype, "start");

      const orchestrator = new Orchestrator(
        testCwd,
        {
          ...dummyConfig,
          tools: {
            ...dummyConfig.tools,
            mcp: { enabled: true },
          },
        },
        mockProvider,
        "Test user task",
        dummyInteraction,
      );

      await orchestrator.run();

      expect(plannerCalled).toBe(true);
      expect(coderCalled).toBe(true);
      expect(reviewerCalled).toBe(true);
      expect(maxActiveReviewers).toBe(2);
      expect(mcpStartSpy).not.toHaveBeenCalled();

      // Verify git worktree methods were invoked
      expect(isGitRepoSpy).toHaveBeenCalled();
      expect(createWorktreeSpy).toHaveBeenCalled();
      expect(mergeAndCleanupSpy).toHaveBeenCalled();

      // Verify plan file was written
      const planPath = path.resolve(testCwd, ".cobun", "task.md");
      expect(fs.existsSync(planPath)).toBe(true);
      expect(fs.readFileSync(planPath, "utf8")).toContain(
        "Plan: Add a new test file.",
      );
      const run = new AgentRunStore(testCwd).listRuns(1)[0];
      expect(run?.agents).toHaveLength(4);
      expect(
        run?.agents.map((agent) => ({
          role: agent.role,
          sessionId: agent.sessionId,
        })),
      ).toEqual([
        { role: "planner", sessionId: expect.stringMatching(/^sess_/) },
        { role: "coder:1", sessionId: expect.stringMatching(/^sess_/) },
        {
          role: "reviewer:correctness",
          sessionId: expect.stringMatching(/^sess_/),
        },
        {
          role: "reviewer:security",
          sessionId: expect.stringMatching(/^sess_/),
        },
      ]);
      for (const agent of run?.agents ?? []) {
        expect(
          fs.existsSync(
            path.join(
              testCwd,
              ".cobun",
              "agent-sessions",
              agent.sessionId!,
              "session.json",
            ),
          ),
        ).toBe(true);
      }
      expect(fs.existsSync(path.join(testCwd, ".cobun", "sessions"))).toBe(
        false,
      );
    },
    ORCHESTRATOR_TEST_TIMEOUT_MS,
  );

  for (const concurrency of [1, 2])
    it(
      "runs disjoint writers with concurrency " + concurrency
        + " and reviews one integrated worktree",
      async () => {
        let activeWriters = 0;
        let maxActiveWriters = 0;
        let releaseWriters: (() => void) | undefined;
        const writersStarted = new Promise<void>((resolve) => {
          releaseWriters = resolve;
        });
        const mockProvider: ModelProvider = {
          id: "openai",
          type: "openai",
          capabilities: {
            streaming: true,
            toolCalls: true,
            jsonMode: true,
            thinking: false,
            vision: false,
            promptCaching: false,
          },
          async *chat(params) {
            if (params.model === "planner-model") {
              yield {
                type: "text_delta" as const,
                text: JSON.stringify({
                  summary: "Implement runtime and documentation independently.",
                  tasks: [
                    {
                      id: "runtime",
                      task: "Implement the runtime change.",
                      scopes: ["src"],
                    },
                    {
                      id: "docs",
                      task: "Document the runtime change.",
                      scopes: ["docs"],
                    },
                  ],
                }),
              };
            } else if (params.model === "coder-model") {
              activeWriters += 1;
              maxActiveWriters = Math.max(maxActiveWriters, activeWriters);
              if (activeWriters === concurrency) releaseWriters?.();
              try {
                await writersStarted;
                if (params.messages.some(message => message.role === "tool")) {
                  yield { type: "text_delta", text: "Writer completed its isolated assignment." };
                } else {
                  const file =
                    JSON.stringify(params.messages).includes("Your assignment: Implement")
                      ? "src/runtime.js"
                      : "docs/example.js";
                  yield {
                    type: "tool_call",
                    toolCall: {
                      id: "write",
                      name: "write_file",
                      arguments: JSON.stringify({ path: file, content: "const ready = true;" }),
                    },
                  };
                }
              } finally {
                activeWriters -= 1;
              }
            } else if (params.model === "reviewer-model") {
              yield {
                type: "text_delta" as const,
                text: '{"verdict":"approved","feedback":""}',
              };
            }
            yield { type: "done" as const };
          },
        };
        vi.spyOn(WorktreeManager.prototype, "isGitRepo").mockReturnValue(true);
        vi.spyOn(WorktreeManager.prototype, "createWorktree").mockImplementation(
          (subagentId) => {
            const worktreePath = path.join(
              testCwd,
              ".cobun",
              "worktrees",
              subagentId,
            );
            fs.mkdirSync(path.join(worktreePath, ".cobun"), { recursive: true });
            const file = subagentId.startsWith("runtime-") ? "src/runtime.js" : "docs/example.js";
            fs.writeFileSync(
              path.join(worktreePath, ".cobun/verification.json"),
              JSON.stringify({ suites: { syntax: "node --check " + file } }),
            );
            return {
              path: worktreePath,
              branchName: `cobun-wt-${subagentId}`,
              baseCommit: "base",
            };
          },
        );
        vi.spyOn(
          WorktreeManager.prototype,
          "listChangedFiles",
        ).mockImplementation((session) =>
          path.basename(session.path).startsWith("integration")
            ? ["src/runtime.js", "docs/example.js"]
            : path.basename(session.path).startsWith("runtime-")
            ? ["src/runtime.js"]
            : ["docs/example.js"]
        );
        vi.spyOn(WorktreeManager.prototype, "pinWriter").mockImplementation(() => {});
        const integrate = vi
          .spyOn(WorktreeManager.prototype, "integrateWorktrees")
          .mockReturnValue({ success: true, integratedCount: 2 });
        const merge = vi
          .spyOn(WorktreeManager.prototype, "mergeAndCleanup")
          .mockReturnValue({ success: true });

        const outcome = await new Orchestrator(
          testCwd,
          {
            ...dummyConfig,
            autoCommit: false,
            agent: { ...dummyConfig.agent, maxReviewConcurrency: concurrency },
            tools: {
              ...dummyConfig.tools,
              bash: { ...dummyConfig.tools.bash, enabled: true, timeoutMs: 15000 },
            },
            security: { ...dummyConfig.security, trustProjectExecutables: true },
          },
          mockProvider,
          "Implement runtime and documentation",
          dummyInteraction,
        ).run();

        if (outcome.status !== "completed") throw Error(JSON.stringify(outcome));
        expect(maxActiveWriters).toBe(concurrency);
        expect(integrate).toHaveBeenCalledOnce();
        expect(integrate.mock.calls[0][0]).toHaveLength(2);
        expect(merge).toHaveBeenCalledOnce();
        const roles = new AgentRunStore(testCwd)
          .listRuns(1)[0]
          ?.agents.map((agent) => agent.role);
        expect(roles).toEqual(
          expect.arrayContaining([
            "planner",
            "writer:runtime",
            "writer:docs",
            "reviewer:correctness",
            "reviewer:security",
          ]),
        );
        expect(
          fs.readFileSync(path.join(testCwd, ".cobun", "task.md"), "utf8"),
        ).toContain('"runtime"');
      },
      ORCHESTRATOR_TEST_TIMEOUT_MS,
    );

  it("never falls back to an unrestricted coder when disjoint writers lose isolation", async () => {
    vi.spyOn(WorktreeManager.prototype, "isGitRepo").mockReturnValue(true);
    vi.spyOn(WorktreeManager.prototype, "createWorktree").mockImplementation(() => {
      throw Error("Cannot create isolated workspace");
    });
    const models: string[] = [];
    const provider: ModelProvider = {
      id: "openai",
      type: "openai",
      capabilities: {
        streaming: true,
        toolCalls: true,
        jsonMode: true,
        thinking: false,
        vision: false,
        promptCaching: false,
      },
      async *chat(input) {
        models.push(input.model);
        yield {
          type: "text_delta",
          text: JSON.stringify({
            summary: "Split runtime and docs.",
            tasks: ["src", "docs"].map(id => ({ id, task: id, scopes: [id] })),
          }),
        };
        yield { type: "done" };
      },
    };
    const result = await new Orchestrator(
      testCwd,
      dummyConfig,
      provider,
      "Split work",
      dummyInteraction,
    ).run();
    expect(result).toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("Cannot create isolated workspace") },
    });
    expect(models).toEqual(["planner-model"]);
  });

  it("rejects a parallel writer that escapes its declared ownership", async () => {
    let reviewerCalled = false;
    const mockProvider: ModelProvider = {
      id: "openai",
      chat: (params: any) =>
        (async function*() {
          if (params.model === "planner-model") {
            yield {
              type: "text_delta" as const,
              text: JSON.stringify({
                summary: "Split runtime and docs.",
                tasks: [
                  { id: "runtime", task: "runtime", scopes: ["src"] },
                  { id: "docs", task: "docs", scopes: ["docs"] },
                ],
              }),
            };
          } else if (params.model === "coder-model") {
            yield { type: "text_delta" as const, text: "done" };
          } else if (params.model === "reviewer-model") {
            reviewerCalled = true;
          }
          yield { type: "done" as const };
        })(),
    } as any;
    vi.spyOn(WorktreeManager.prototype, "isGitRepo").mockReturnValue(true);
    vi.spyOn(WorktreeManager.prototype, "createWorktree").mockImplementation(
      (subagentId) => {
        const worktreePath = path.join(
          testCwd,
          ".cobun",
          "worktrees",
          subagentId,
        );
        fs.mkdirSync(worktreePath, { recursive: true });
        return {
          path: worktreePath,
          branchName: `cobun-wt-${subagentId}`,
          baseCommit: "base",
        };
      },
    );
    vi.spyOn(WorktreeManager.prototype, "listChangedFiles").mockReturnValue([
      "outside/escape.ts",
    ]);
    const integrate = vi.spyOn(WorktreeManager.prototype, "integrateWorktrees");
    const merge = vi.spyOn(WorktreeManager.prototype, "mergeAndCleanup");
    vi.spyOn(WorktreeManager.prototype, "discardWorktree").mockImplementation(
      () => {},
    );

    const outcome = await new Orchestrator(
      testCwd,
      dummyConfig,
      mockProvider,
      "Test writer scope enforcement",
      dummyInteraction,
    ).run();

    expect(outcome).toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("outside its ownership") },
    });
    expect(integrate).not.toHaveBeenCalled();
    expect(merge).not.toHaveBeenCalled();
    expect(reviewerCalled).toBe(false);
  });

  it(
    "should fall back to main workspace when Git is not available",
    async () => {
      let plannerCalled = false;
      let coderCalled = false;
      let reviewerCalled = false;

      const mockProvider: ModelProvider = {
        id: "openai",
        chat: (params: any) => {
          return (async function*() {
            if (params.model === "planner-model") {
              plannerCalled = true;
              yield {
                type: "text_delta" as const,
                text: "Plan: Add a new test file.",
              };
            } else if (params.model === "coder-model") {
              coderCalled = true;
              yield { type: "text_delta" as const, text: "Coder finished." };
            } else if (params.model === "reviewer-model") {
              reviewerCalled = true;
              yield {
                type: "text_delta" as const,
                text: '{"verdict":"approved","feedback":""}',
              };
            }
            yield { type: "done" as const };
          })();
        },
      } as any;

      const isGitRepoSpy = vi
        .spyOn(WorktreeManager.prototype, "isGitRepo")
        .mockReturnValue(false);

      const createWorktreeSpy = vi.spyOn(
        WorktreeManager.prototype,
        "createWorktree",
      );
      const mergeAndCleanupSpy = vi.spyOn(
        WorktreeManager.prototype,
        "mergeAndCleanup",
      );

      const orchestrator = new Orchestrator(
        testCwd,
        dummyConfig,
        mockProvider,
        "Test user task",
        dummyInteraction,
      );

      await orchestrator.run();

      expect(plannerCalled).toBe(true);
      expect(coderCalled).toBe(true);
      expect(reviewerCalled).toBe(true);

      // Verify isGitRepo checked, but worktrees not used
      expect(isGitRepoSpy).toHaveBeenCalled();
      expect(createWorktreeSpy).not.toHaveBeenCalled();
      expect(mergeAndCleanupSpy).not.toHaveBeenCalled();

      // Verify plan file was written
      const planPath = path.resolve(testCwd, ".cobun", "task.md");
      expect(fs.existsSync(planPath)).toBe(true);
    },
    ORCHESTRATOR_TEST_TIMEOUT_MS,
  );

  it("propagates a coder provider failure without running the reviewer", async () => {
    let reviewerCalled = false;
    const output: string[] = [];
    const mockProvider: ModelProvider = {
      id: "openai",
      chat: (params: any) =>
        (async function*() {
          if (params.model === "planner-model") {
            yield { type: "text_delta" as const, text: "Plan" };
          } else if (params.model === "coder-model") {
            yield {
              type: "error" as const,
              error: new Error("HTTP 401 Bearer orchestration-secret"),
            };
          } else if (params.model === "reviewer-model") {
            reviewerCalled = true;
            yield {
              type: "text_delta" as const,
              text: '{"verdict":"approved","feedback":""}',
            };
          }
          yield { type: "done" as const };
        })(),
    } as any;
    vi.spyOn(WorktreeManager.prototype, "isGitRepo").mockReturnValue(false);

    const outcome = await new Orchestrator(
      testCwd,
      dummyConfig,
      mockProvider,
      "Test failed coder outcome",
      {
        ...dummyInteraction,
        showText: (text) => output.push(text),
      },
    ).run();

    expect(outcome).toMatchObject({
      status: "failed",
      error: { code: "provider_error" },
    });
    expect(JSON.stringify(outcome)).not.toContain("orchestration-secret");
    expect(reviewerCalled).toBe(false);
    expect(output.join("\n")).not.toContain(
      "Multi-agent task completed successfully",
    );
  });

  it("steers one active child without cancelling sibling agents", () => {
    const orchestrator = new Orchestrator(
      testCwd,
      dummyConfig,
      { id: "openai" } as ModelProvider,
      "Steer one reviewer",
      dummyInteraction,
    );
    const enqueueUserInput = vi.fn();
    const recordSteering = vi.spyOn(
      AgentRunTracker.prototype,
      "recordSteering",
    );
    (
      orchestrator as unknown as {
        activeLoops: Map<string, { enqueueUserInput: typeof enqueueUserInput }>;
      }
    ).activeLoops.set("agent_steer-test", { enqueueUserInput });

    expect(
      orchestrator.steerAgent(
        "agent_steer-test",
        "Also verify the keyboard flow.",
      ),
    ).toBe(true);
    expect(enqueueUserInput).toHaveBeenCalledWith(
      "Also verify the keyboard flow.",
      { mode: "steer", source: "web" },
    );
    expect(recordSteering).toHaveBeenCalledWith("agent_steer-test");
    expect(orchestrator.steerAgent("agent_missing", "ignored")).toBe(false);
  });

  it(
    "should fall back to main workspace when createWorktree fails",
    async () => {
      let plannerCalled = false;
      let coderCalled = false;
      let reviewerCalled = false;

      const mockProvider: ModelProvider = {
        id: "openai",
        chat: (params: any) => {
          return (async function*() {
            if (params.model === "planner-model") {
              plannerCalled = true;
              yield {
                type: "text_delta" as const,
                text: "Plan: Add a new test file.",
              };
            } else if (params.model === "coder-model") {
              coderCalled = true;
              yield { type: "text_delta" as const, text: "Coder finished." };
            } else if (params.model === "reviewer-model") {
              reviewerCalled = true;
              yield {
                type: "text_delta" as const,
                text: '{"verdict":"approved","feedback":""}',
              };
            }
            yield { type: "done" as const };
          })();
        },
      } as any;

      const isGitRepoSpy = vi
        .spyOn(WorktreeManager.prototype, "isGitRepo")
        .mockReturnValue(true);

      const createWorktreeSpy = vi
        .spyOn(WorktreeManager.prototype, "createWorktree")
        .mockImplementation(() => {
          throw new Error("Simulated worktree creation error");
        });

      const mergeAndCleanupSpy = vi.spyOn(
        WorktreeManager.prototype,
        "mergeAndCleanup",
      );

      const orchestrator = new Orchestrator(
        testCwd,
        dummyConfig,
        mockProvider,
        "Test user task",
        dummyInteraction,
      );

      await orchestrator.run();

      expect(plannerCalled).toBe(true);
      expect(coderCalled).toBe(true);
      expect(reviewerCalled).toBe(true);

      // Verify isGitRepo and createWorktree called, but mergeAndCleanup not called due to failure
      expect(isGitRepoSpy).toHaveBeenCalled();
      expect(createWorktreeSpy).toHaveBeenCalled();
      expect(mergeAndCleanupSpy).not.toHaveBeenCalled();

      // Verify plan file was written
      const planPath = path.resolve(testCwd, ".cobun", "task.md");
      expect(fs.existsSync(planPath)).toBe(true);
    },
    ORCHESTRATOR_TEST_TIMEOUT_MS,
  );

  it(
    "does not merge rejected or malformed reviewer verdicts",
    async () => {
      let reviewerCalls = 0;
      const mockProvider: ModelProvider = {
        id: "openai",
        chat: (params: any) =>
          (async function*() {
            if (params.model === "planner-model") {
              yield { type: "text_delta" as const, text: "Plan" };
            } else if (params.model === "coder-model") {
              yield { type: "text_delta" as const, text: "Coder finished" };
            } else if (params.model === "reviewer-model") {
              reviewerCalls++;
              yield {
                type: "text_delta" as const,
                text: reviewerCalls === 1
                  ? "NOT APPROVED"
                  : '{"verdict":"rejected","feedback":"tests failed"}',
              };
            }
            yield { type: "done" as const };
          })(),
      } as any;
      vi.spyOn(WorktreeManager.prototype, "isGitRepo").mockReturnValue(true);
      vi.spyOn(WorktreeManager.prototype, "createWorktree").mockImplementation(
        () => {
          const worktreePath = path.join(
            testCwd,
            ".cobun",
            "worktrees",
            "review-gate",
          );
          fs.mkdirSync(worktreePath, { recursive: true });
          return {
            path: worktreePath,
            branchName: "cobun-wt-review-gate-test",
          };
        },
      );
      const merge = vi.spyOn(WorktreeManager.prototype, "mergeAndCleanup");
      const discard = vi
        .spyOn(WorktreeManager.prototype, "discardWorktree")
        .mockImplementation(() => {});

      await new Orchestrator(
        testCwd,
        {
          ...dummyConfig,
          agent: { ...dummyConfig.agent, maxReviewAttempts: 1 },
        },
        mockProvider,
        "Test review gate",
        dummyInteraction,
      ).run();

      expect(reviewerCalls).toBe(2);
      expect(merge).not.toHaveBeenCalled();
      expect(discard).toHaveBeenCalledOnce();
    },
    ORCHESTRATOR_TEST_TIMEOUT_MS,
  );

  it(
    "refuses to merge a reviewer-approved workspace whose files changed during review",
    async () => {
      const dir = path.join(testCwd, ".cobun", "worktrees", "review");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "delivery.txt"), "version one");
      vi.spyOn(WorktreeManager.prototype, "isGitRepo").mockReturnValue(true);
      vi.spyOn(WorktreeManager.prototype, "createWorktree").mockReturnValue({
        path: dir,
        branchName: "cobun-wt-review",
        baseCommit: "base",
      });
      vi.spyOn(WorktreeManager.prototype, "listChangedFiles").mockReturnValue(["delivery.txt"]);
      const merge = vi.spyOn(WorktreeManager.prototype, "mergeAndCleanup");
      vi.spyOn(WorktreeManager.prototype, "discardWorktree").mockImplementation(() => {});
      const provider: ModelProvider = {
        id: "openai",
        type: "openai",
        capabilities: {
          streaming: true,
          toolCalls: true,
          jsonMode: true,
          thinking: false,
          vision: false,
          promptCaching: false,
        },
        async *chat(input) {
          let text = "Proposed change.";
          if (input.model === "planner-model")
            text = JSON.stringify({
              summary: "Make change",
              tasks: [{ id: "work", task: "Preserve the legacy export", scopes: ["workspace"] }],
            });
          if (input.model === "coder-model")
            expect(JSON.stringify(input.messages)).toContain("Preserve the legacy export");
          if (input.model === "reviewer-model") {
            expect(JSON.stringify(input.messages)).toContain("delivery.txt");
            fs.writeFileSync(path.join(dir, "delivery.txt"), "concurrent write");
            text = JSON.stringify({ verdict: "approved" });
          }
          yield { type: "text_delta", text };
          yield { type: "done" };
        },
      };
      const outcome = await new Orchestrator(
        testCwd,
        { ...dummyConfig, agent: { ...dummyConfig.agent, teamPreset: "fast" } },
        provider,
        "Keep the consumer working",
        dummyInteraction,
      ).run();
      expect(outcome).toMatchObject({
        status: "failed",
        error: { message: expect.stringContaining("review is stale") },
      });
      expect(merge).not.toHaveBeenCalled();
    },
    ORCHESTRATOR_TEST_TIMEOUT_MS,
  );
});
