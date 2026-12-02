import type { BasicBlock } from "../../analysis/cfg";

export interface ControlFlowAnomalyReport {
  unreachableBlocks: number[];
  jumpChains: Array<{ from: number; to: number }>;
  dispatcherLoops: number[];
}

export function analyzeControlFlowAnomalies(
  blocks: BasicBlock[]
): ControlFlowAnomalyReport {
  if (blocks.length === 0) {
    return { unreachableBlocks: [], jumpChains: [], dispatcherLoops: [] };
  }

  const blockByStart = new Map(blocks.map((b) => [b.start, b]));
  const reachable = new Set<number>([blocks[0].start]);
  const queue = [blocks[0].start];

  while (queue.length > 0) {
    const start = queue.shift()!;
    const block = blockByStart.get(start);
    if (!block) continue;
    for (const succ of block.successors) {
      if (!reachable.has(succ)) {
        reachable.add(succ);
        queue.push(succ);
      }
    }
  }

  const unreachableBlocks = blocks
    .filter((b) => !reachable.has(b.start))
    .map((b) => b.id);

  const jumpChains: Array<{ from: number; to: number }> = [];
  for (const block of blocks) {
    if (
      block.instructions.length === 1 &&
      (block.instructions[0].name === "JUMP" ||
        block.instructions[0].name === "JUMPX") &&
      block.instructions[0].target !== undefined
    ) {
      jumpChains.push({
        from: block.start,
        to: block.instructions[0].target
      });
    }
  }

  const dispatcherLoops = blocks
    .filter((b) => b.successors.length >= 4 && b.successors.some((s) => s <= b.start))
    .map((b) => b.id);

  return { unreachableBlocks, jumpChains, dispatcherLoops };
}
