import { AgentLoop } from "../agent/AgentLoop.js";

/** Keep workspace teardown behind the lifetime of every writable test session. */
export function createAgentLoopFixture() {
  const loops: AgentLoop[] = [];
  return {
    initialize(...args: Parameters<typeof AgentLoop.initialize>): AgentLoop {
      const loop = AgentLoop.initialize(...args);
      loops.push(loop);
      return loop;
    },
    async dispose(): Promise<void> {
      await Promise.all(loops.splice(0).map((loop) => loop.dispose()));
    },
  };
}
