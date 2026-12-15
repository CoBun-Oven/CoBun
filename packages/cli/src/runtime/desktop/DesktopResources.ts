import { availableParallelism, totalmem } from "node:os";

const MiB = 1024 ** 2;
export interface MachineResources {
  cores: number;
  memory: number;
  available: number;
}

/** Sample on admission. Free pages alone exclude reclaimable caches on macOS. */
export function machineResources(): MachineResources {
  const physical = totalmem();
  const limit = process.constrainedMemory();
  const memory = limit > 0 ? Math.min(physical, limit) : physical;
  return {
    cores: availableParallelism(),
    memory,
    available: Math.min(memory, process.availableMemory()),
  };
}

/** Reserve capacity for foreground navigation and the OS. Caps also bound the peer list on IPC. */
export function desktopBudget({ cores, memory, available }: MachineResources) {
  const reserve = Math.min(1024 * MiB, memory / 8);
  const pressure = available < reserve;
  // Task processes own an agent, providers and an index. Chats share these process costs.
  // A third core can host a second I/O-bound turn without consuming the UI core.
  const tasks = Math.max(1, Math.min(8, Math.ceil(cores / 2), Math.floor(memory / (2048 * MiB))));
  const chats = Math.max(2, Math.min(24, cores * 2, Math.floor(memory / (768 * MiB))));
  return {
    tasks: pressure ? 1 : tasks,
    chats: pressure ? 2 : chats,
    warmMs: available < reserve + 512 * MiB ? 0 : 30_000,
  };
}
