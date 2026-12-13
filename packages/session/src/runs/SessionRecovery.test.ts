import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { SessionManager } from "../SessionManager.js";

it("recovers a killed writer's reply, input queue and plan once across two reopens", () => {
  const workspace = mkdtempSync(join(tmpdir(), "cobun-session-recovery-"));
  const owner = new SessionManager(workspace, undefined, true);
  const reader = new SessionManager(workspace, undefined, true);
  try {
    const { id } = owner.startNewSession("fixture", "fixture");
    owner.releaseOwnership();
    const script = `
      import { SessionManager } from ${
        JSON.stringify(new URL("../SessionManager.ts", import.meta.url).href)
      };
      const manager=new SessionManager(process.argv[1],undefined,true);
      const id=process.argv[2];
      manager.resumeSession(id);
      const now=new Date().toISOString();
      manager.setRunState("running","model_request",{attempt:3});
      manager.saveTaskPlan([{id:"step_one", text:"finish",status:"in_progress",createdAt:now,updatedAt:now}]);
      for (const tag of ["accepted","pending"]) {
        manager.enqueueAgentInput({id:"input_"+tag,mode:"follow_up",source:"web",text:tag,attachments:[],createdAt:now});
      }
      manager.saveHistory([{
        id:"parent",role:"user",createdAt:now,content:[{type:"text",text:"accepted"}],
        metadata:{kind:"queued_follow_up",queueId:"input_accepted"}
      }]);
      const stream=manager.getSessionStore().streamingReply(id,{
        id:"reply",model:"fixture",parentId:"parent",parentRole:"user",createdAt:now
      });
      stream.append("partial ");
      stream.append("answer");
      process.kill(process.pid,"SIGKILL");
    `;
    const child = spawnSync(process.execPath, [
      "--import",
      new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
      "--input-type=module",
      "-e",
      script,
      workspace,
      id,
    ], { timeout: 15000, encoding: "utf8" });
    expect(child.error).toBeUndefined();
    expect(child.status, child.stderr).not.toBe(0);
    for (let pass = 0; pass < 2; pass++) {
      const current = pass ? owner : reader;
      current.resumeSession(id);
      expect(current.getRunJournal()).toMatchObject({
        state: "interrupted",
        recoveryCount: 1,
        attempt: 3,
      });
      expect(current.getTaskPlan()?.items[0].status).toBe("pending");
      expect(current.getAgentInputQueue()?.items.map(input => input.id)).toEqual(["input_pending"]);
      const history = current.getHistory();
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({
        id: "reply",
        metadata: { completionStatus: "interrupted", incomplete: true },
      });
      expect(history[1].content.map(block => block.type === "text" ? block.text : "").join(""))
        .toBe("partial answer");
      if (pass) expect(current.getRecoveryReport()).toBeUndefined();
      else expect(current.getRecoveryReport()?.resetPlanItems).toBe(1);
      current.releaseOwnership();
    }
  } finally {
    reader.releaseOwnership();
    owner.releaseOwnership();
    rmSync(workspace, { recursive: true, force: true });
  }
});
