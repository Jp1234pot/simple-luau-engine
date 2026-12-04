import type { BasicBlock } from "./cfg";

export interface ReachabilityResult {
  reachableBlockStarts: number[];
  unreachableBlockStarts: number[];
}

/**
 * Classifies CFG blocks by whether they can be reached from the entry block.
 *
 * The first block in the array is treated as the entry.
 * Successors are block start PCs, matching the representation in BasicBlock.
 * The input CFG is not modified.
 */
export function analyzeReachability(
  blocks: BasicBlock[]
): ReachabilityResult {
  if (blocks.length === 0) {
    return {
      reachableBlockStarts: [],
      unreachableBlockStarts: []
    };
  }

  const blockByStart = new Map(
    blocks.map((block) => [block.start, block])
  );

  const reachable = new Set<number>();
  const pending = [blocks[0].start];

  while (pending.length > 0) {
    const current = pending.pop()!;

    if (reachable.has(current)) {
      continue;
    }

    const block = blockByStart.get(current);

    if (!block) {
      continue;
    }

    reachable.add(current);

    for (const successor of block.successors) {
      if (!reachable.has(successor)) {
        pending.push(successor);
      }
    }
  }

  return {
    reachableBlockStarts: blocks
      .filter((block) => reachable.has(block.start))
      .map((block) => block.start),

    unreachableBlockStarts: blocks
      .filter((block) => !reachable.has(block.start))
      .map((block) => block.start)
  };
}
