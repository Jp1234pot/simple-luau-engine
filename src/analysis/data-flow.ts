import type { BasicBlock } from "./cfg";
import { analyzeReachability } from "./reachability";

export type DataFlowDirection = "forward" | "backward";

/**
 * A generic CFG data-flow problem.
 *
 * This solver does not assign meanings to Luau opcodes. A later opcode
 * semantics layer supplies the transfer function and lattice operations.
 * Implementations must keep transfer/meet results immutable and provide an
 * equality function appropriate for their state representation.
 */
export interface DataFlowProblem<State> {
  direction: DataFlowDirection;
  initialState: State;
  /** Forward: fixed IN states. Backward: fixed OUT states. */
  boundaryStates?: ReadonlyMap<number, State>;
  meet(states: readonly State[]): State;
  transfer(block: BasicBlock, input: State): State;
  equals(left: State, right: State): boolean;
}

export interface DataFlowResult<State> {
  inStates: ReadonlyMap<number, State>;
  outStates: ReadonlyMap<number, State>;
  reachableBlockStarts: readonly number[];
}

/**
 * Solves a forward or backward data-flow problem over reachable CFG blocks.
 * CFG edges use block start PCs. Unreachable blocks are excluded.
 *
 * The supplied lattice and transfer function must guarantee convergence.
 */
export function solveDataFlow<State>(
  blocks: readonly BasicBlock[],
  problem: DataFlowProblem<State>
): DataFlowResult<State> {
  if (blocks.length === 0) {
    return {
      inStates: new Map(),
      outStates: new Map(),
      reachableBlockStarts: []
    };
  }

  const blockByStart = new Map(blocks.map((block) => [block.start, block]));
  const reachability = analyzeReachability([...blocks]);
  const reachable = new Set(reachability.reachableBlockStarts);
  const orderedBlocks = blocks.filter((block) => reachable.has(block.start));

  const predecessors = new Map<number, number[]>();
  for (const block of orderedBlocks) {
    predecessors.set(block.start, []);
  }
  for (const block of orderedBlocks) {
    for (const successor of block.successors) {
      if (reachable.has(successor)) {
        predecessors.get(successor)?.push(block.start);
      }
    }
  }

  const inStates = new Map<number, State>();
  const outStates = new Map<number, State>();
  for (const block of orderedBlocks) {
    inStates.set(block.start, problem.initialState);
    outStates.set(block.start, problem.initialState);
  }

  const queue = problem.direction === "forward"
    ? orderedBlocks.map((block) => block.start)
    : [...orderedBlocks].reverse().map((block) => block.start);
  const queued = new Set(queue);

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const start = queue[cursor];
    queued.delete(start);
    const block = blockByStart.get(start);
    if (!block) continue;

    if (problem.direction === "forward") {
      const incoming = problem.boundaryStates?.has(start)
        ? problem.boundaryStates.get(start)!
        : (() => {
            const states = (predecessors.get(start) ?? [])
              .map((predecessor) => outStates.get(predecessor))
              .filter((state): state is State => state !== undefined);
            return states.length === 0
              ? problem.initialState
              : problem.meet(states);
          })();

      inStates.set(start, incoming);
      const outgoing = problem.transfer(block, incoming);
      const previous = outStates.get(start)!;
      outStates.set(start, outgoing);

      if (!problem.equals(previous, outgoing)) {
        for (const successor of block.successors) {
          if (reachable.has(successor) && !queued.has(successor)) {
            queue.push(successor);
            queued.add(successor);
          }
        }
      }
    } else {
      const outgoing = problem.boundaryStates?.has(start)
        ? problem.boundaryStates.get(start)!
        : (() => {
            const states = block.successors
              .filter((successor) => reachable.has(successor))
              .map((successor) => inStates.get(successor))
              .filter((state): state is State => state !== undefined);
            return states.length === 0
              ? problem.initialState
              : problem.meet(states);
          })();

      outStates.set(start, outgoing);
      const incoming = problem.transfer(block, outgoing);
      const previous = inStates.get(start)!;
      inStates.set(start, incoming);

      if (!problem.equals(previous, incoming)) {
        for (const predecessor of predecessors.get(start) ?? []) {
          if (!queued.has(predecessor)) {
            queue.push(predecessor);
            queued.add(predecessor);
          }
        }
      }
    }
  }

  return {
    inStates,
    outStates,
    reachableBlockStarts: orderedBlocks.map((block) => block.start)
  };
}
