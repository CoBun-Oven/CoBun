import {
  mockModule,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";

const client = {
  health: vi.fn(),
  listTasks: vi.fn(),
  submitTask: vi.fn(),
  lookupSubmission: vi.fn(),
  getTask: vi.fn(),
  cancelTask: vi.fn(),
  resumeTask: vi.fn(),
  removeTask: vi.fn(),
  shutdown: vi.fn(),
  readEvents: vi.fn(),
  followEvents: vi.fn(),
};

await mockModule(import.meta.resolve("@cobun-oven/daemon"), async (loadOriginal) => ({
  ...(await loadOriginal()),
  DaemonClient: vi.fn(function MockDaemonClient() {
    return client;
  }),
  DaemonServer: vi.fn(),
  DaemonStore: vi.fn(),
  DaemonTokenStore: vi.fn(),
  DaemonTaskIdSchema: { parse: (value: string) => value },
}));

const { runDaemonCommand } = await import("./daemon.js");
const { DaemonSubmissionUnconfirmed } = await import("@cobun-oven/daemon");

describe("remote daemon CLI controls", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubEnv("COBUN_DAEMON_TOKEN", "remote-token");
    client.health.mockResolvedValue({
      schemaVersion: 1,
      ok: true,
      protocolVersion: 1,
      instanceId: "daemon_1234567890abcdef12345678",
      accepting: true,
      activeTasks: 0,
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the typed client for remote health and never local metadata", async () => {
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await expect(
      runDaemonCommand("status", {
        remoteUrl: "https://daemon.example",
        json: true,
      }),
    ).resolves.toBe(0);
    expect(client.health).toHaveBeenCalledOnce();
    expect(output).toHaveBeenCalledWith(
      expect.stringContaining('"instanceId"'),
    );
  });

  it("renders bounded recovery receipts without forcing JSON mode", async () => {
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    client.listTasks.mockResolvedValue([
      {
        id: "task_1234567890abcdef12345678",
        state: "orphaned",
        attempt: 2,
        failureCode: "lease_expired",
        retryable: true,
        recoveryHint: "Inspect the workspace, then resume explicitly.",
      },
    ]);
    await expect(
      runDaemonCommand("tasks", {
        remoteUrl: "https://daemon.example",
      }),
    ).resolves.toBe(0);
    expect(output.mock.calls.flat().join("\n")).toContain("lease_expired");
    expect(output.mock.calls.flat().join("\n")).toContain("resume explicitly");
  });

  it("replays remote events through the same typed bounded client", async () => {
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    client.readEvents.mockResolvedValue({
      events: [
        {
          schemaVersion: 1,
          taskId: "task_1234567890abcdef12345678",
          sequence: 1,
          timestamp: "2026-08-16T00:00:00.000Z",
          type: "task_started",
          payload: {},
        },
      ],
      resyncRequired: false,
    });
    await expect(
      runDaemonCommand("events", {
        remoteUrl: "https://daemon.example",
        taskId: "task_1234567890abcdef12345678",
        json: true,
      }),
    ).resolves.toBe(0);
    expect(client.readEvents).toHaveBeenCalledWith(
      "task_1234567890abcdef12345678",
      { after: 0, limit: 200 },
    );
    expect(output).toHaveBeenCalledWith(
      expect.stringContaining("task_started"),
    );
  });

  it("rejects remote plaintext HTTP except loopback", async () => {
    await expect(
      runDaemonCommand("status", {
        remoteUrl: "http://daemon.example",
      }),
    ).rejects.toThrow("HTTPS");
  });

  it("requires an explicitly remote-visible workspace for handoff", async () => {
    await expect(
      runDaemonCommand("submit", {
        remoteUrl: "https://daemon.example",
        prompt: "run remotely",
      }),
    ).rejects.toThrow("remote-visible");
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    client.submitTask.mockResolvedValue({
      schemaVersion: 1,
      ok: true,
      replayed: true,
      task: { id: "task_1234567890abcdef12345678" },
    });
    await expect(
      runDaemonCommand("submit", {
        remoteUrl: "https://daemon.example",
        prompt: "run remotely",
        taskCwd: "/srv/cobun/project",
        idempotencyKey: "remote-retry",
        json: true,
      }),
    ).resolves.toBe(0);
    expect(output).toHaveBeenCalledWith(expect.stringContaining('"replayed": true'));
    expect(client.submitTask).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/srv/cobun/project", idempotencyKey: "remote-retry" }),
    );
  });
  it("checks the original submission when receipt-only is requested", async () => {
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    client.submitTask.mockClear();
    client.lookupSubmission.mockResolvedValue({
      schemaVersion: 1,
      ok: true,
      replayed: true,
      task: { id: "task_1234567890abcdef12345678" },
    });
    await expect(runDaemonCommand("submit", {
      remoteUrl: "https://daemon.example",
      prompt: "run remotely",
      taskCwd: "/srv/cobun/project",
      idempotencyKey: "receipt-key",
      receiptOnly: true,
      json: true,
    })).resolves.toBe(0);
    expect(client.submitTask).not.toHaveBeenCalled();
    expect(client.lookupSubmission).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "receipt-key", cwd: "/srv/cobun/project" }),
    );
    expect(output).toHaveBeenCalledWith(expect.stringContaining('"replayed": true'));
  });

  it("returns the recovery key in a machine-readable unconfirmed result", async () => {
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    client.submitTask.mockRejectedValueOnce(new DaemonSubmissionUnconfirmed("recovery-key"));
    await expect(runDaemonCommand("submit", {
      remoteUrl: "https://daemon.example",
      prompt: "run remotely",
      taskCwd: "/srv/cobun/project",
      json: true,
    })).resolves.toBe(1);
    expect(output).toHaveBeenCalledWith(
      expect.stringContaining('"idempotencyKey": "recovery-key"'),
    );
    expect(output).toHaveBeenCalledWith(
      expect.stringContaining('"code": "submission_unconfirmed"'),
    );
  });
});
