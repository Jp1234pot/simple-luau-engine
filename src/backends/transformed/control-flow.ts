import { analyzeReachability } from "../../analysis/reachability";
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

  const reachability = analyzeReachability(blocks);
  const unreachableStarts = new Set(reachability.unreachableBlockStarts);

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
    .filter((block) =>
      block.successors.length >= 4 &&
      block.successors.some((successor) => successor <= block.start)
    )
    .map((block) => block.id);

  return {
    unreachableBlocks: blocks
      .filter((block) => unreachableStarts.has(block.start))
      .map((block) => block.id),
    jumpChains,
    dispatcherLoops
  };
}
