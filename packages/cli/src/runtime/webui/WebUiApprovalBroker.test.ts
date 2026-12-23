import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { toolApprovalCopy, WebUiApprovalBroker } from "./WebUiApprovalBroker.js";

describe("WebUiApprovalBroker", () => {
  it("holds one sanitized approval and resolves the matching decision", async () => {
    const broker = new WebUiApprovalBroker();
    const result = broker.request({
      kind: "tool",
      title: "Run bash",
      reason: "Bearer private-token-value",
      preview: "+ safe\n- secret=private-value",
      toolCallId: "tool-1",
      agentId: "agent_reviewer-1",
      agentRole: "reviewer:security",
    });
    const pending = broker.getPending();

    expect(pending).toMatchObject({
      kind: "tool",
      title: "Run bash",
      reason: "Bearer ***REDACTED***",
      toolCallId: "tool-1",
      agentId: "agent_reviewer-1",
      agentRole: "reviewer:security",
    });
    expect(broker.respond({ id: "stale-id", approved: true }).ok).toBe(false);
    expect(broker.respond({ id: pending!.id, approved: true }).ok).toBe(true);
    await expect(result).resolves.toBe(true);
    expect(broker.getPending()).toBeUndefined();
  });

  it("denies a pending request when the Web turn is cancelled", async () => {
    const broker = new WebUiApprovalBroker();
    const result = broker.request({
      kind: "change",
      title: "Review change",
      reason: "Review the diff",
    });
    broker.cancel();
    await expect(result).resolves.toBe(false);
  });

  it("serializes concurrent approvals and preserves their agent ownership", async () => {
    const broker = new WebUiApprovalBroker();
    const first = broker.request({
      kind: "tool",
      title: "Run tests",
      reason: "Correctness review",
      agentId: "agent_correctness",
      agentRole: "reviewer:correctness",
    });
    const second = broker.request({
      kind: "tool",
      title: "Inspect dependencies",
      reason: "Security review",
      agentId: "agent_security",
      agentRole: "reviewer:security",
    });

    const firstPending = broker.getPending();
    expect(firstPending?.agentId).toBe("agent_correctness");
    expect(broker.respond({ id: firstPending!.id, approved: true }).ok).toBe(
      true,
    );
    await expect(first).resolves.toBe(true);
    const secondPending = broker.getPending();
    expect(secondPending).toMatchObject({
      agentId: "agent_security",
      agentRole: "reviewer:security",
    });
    expect(broker.respond({ id: secondPending!.id, approved: false }).ok).toBe(
      true,
    );
    await expect(second).resolves.toBe(false);
  });

  it("denies active and queued approvals together on cancellation", async () => {
    const broker = new WebUiApprovalBroker();
    const first = broker.request({
      kind: "action",
      title: "First",
      reason: "First reason",
    });
    const second = broker.request({
      kind: "action",
      title: "Second",
      reason: "Second reason",
    });

    broker.cancel();

    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(broker.getPending()).toBeUndefined();
  });

  it("removes only the cancelled owner's active or queued request and rejects a late decision", async () => {
    const broker = new WebUiApprovalBroker();
    const request = (title: string, signal?: AbortSignal) =>
      broker.request({ kind: "tool", title, reason: title }, signal);
    const a = new AbortController(), b = new AbortController();
    const first = request("A", a.signal), stale = broker.getPending()!.id;
    const second = request("B", b.signal), third = request("C");
    b.abort();
    expect(await second).toBe(false);
    expect(broker.getPending()?.title).toBe("A");
    a.abort();
    expect(await first).toBe(false);
    expect(broker.getPending()?.title).toBe("C");
    expect(broker.respond({ id: stale, approved: true }).ok).toBe(false);
    expect(await request("Never queued", b.signal)).toBe(false);
    broker.respond({ id: broker.getPending()!.id, approved: true });
    expect(await third).toBe(true);
  });

  it("starts an approval timeout only after that request becomes active", async () => {
    vi.useFakeTimers();
    try {
      const broker = new WebUiApprovalBroker();
      const first = broker.request({
        kind: "action",
        title: "First",
        reason: "First reason",
      });
      const second = broker.request({
        kind: "action",
        title: "Second",
        reason: "Second reason",
      });

      await vi.advanceTimersByTimeAsync(10 * 60 * 1_000);
      await expect(first).resolves.toBe(false);
      expect(broker.getPending()?.title).toBe("Second");

      await vi.advanceTimersByTimeAsync(9 * 60 * 1_000);
      expect(broker.getPending()?.title).toBe("Second");
      await vi.advanceTimersByTimeAsync(60 * 1_000);
      await expect(second).resolves.toBe(false);
      expect(broker.getPending()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects excess concurrent approvals without displacing active work", async () => {
    const broker = new WebUiApprovalBroker();
    const requests = Array.from({ length: 17 }, (_, index) =>
      broker.request({
        kind: "action",
        title: `Approval ${index + 1}`,
        reason: "Bounded concurrent request",
      }));

    expect(() =>
      broker.request({
        kind: "action",
        title: "Overflow",
        reason: "Must not enter the queue",
      })
    ).toThrow("approval queue capacity");
    expect(broker.getPending()?.title).toBe("Approval 1");
    broker.cancel();
    await expect(Promise.all(requests)).resolves.toEqual(
      Array.from({ length: 17 }, () => false),
    );
  });
});

describe("tool approval copy", () => {
  it("shows one protected destination and retains the billing warning", () => {
    const request = toolApprovalCopy(
      "zh",
      "generate_image",
      'Tool requested access to protected path "雪山.png".',
      "雪山.png",
    );
    expect(request.title).toBe("允许生成图片吗？");
    expect(request.reason).toBe("保存至受保护路径「雪山.png」 · 可能产生费用");
    expect(request.preview).toBeUndefined();
  });

  it("keeps a different preview and the complete policy warning", () => {
    const policy = 'Tool requested access to protected path "original.png".';
    const request = toolApprovalCopy("en", "generate_video", policy, "output.mp4");
    expect(request.reason).toContain(policy);
    expect(request.reason).toContain("charges");
    expect(request.preview).toBe("output.mp4");
    const command = toolApprovalCopy("zh-TW", "bash", "Review command", "pnpm build");
    expect(command.reason).toBe("Review command");
    expect(command.preview).toBe("pnpm build");
    expect(command.title).toContain("bash");
  });
});

it("presents every media option and keeps unknown fields visible in the original preview", () => {
  const reason =
    "Hearth · video-model · Send this prompt to the configured media service? Additional charges may apply.";
  const input = {
    path: "雪山.mp4",
    prompt: "飘落的雪花\n+ 灯光",
    duration: 6,
    resolution: "720P",
    ratio: "16:9",
  };
  const copy = (name: string, value: unknown) =>
    toolApprovalCopy("zh-TW", name, reason, JSON.stringify(value));
  expect(copy("generate_video", input)).toEqual({
    title: "允許生成影片嗎？",
    reason: "Hearth · video-model · 可能產生費用",
    media: "video",
    preview: "雪山.mp4  ·  6 s  ·  16:9  ·  720P\n" + input.prompt,
  });
  expect(copy("generate_image", { path: "冬天.png", prompt: input.prompt }).preview).toBe(
    "冬天.png\n" + input.prompt,
  );
  for (const raw of [
    { ...input, seed: 42 },
    { ...input, path: "not.mp4.png" },
    { ...input, duration: -1 },
  ]) {
    const alternate = copy("generate_video", raw);
    expect(alternate.preview).toBe(JSON.stringify(raw));
    expect(alternate.media).toBeUndefined();
  }
  expect(copy("shell", input).preview).toBe(JSON.stringify(input));
});
