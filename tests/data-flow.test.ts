import { describe, expect, it } from "vitest";
import { solveDataFlow } from "../src/analysis/data-flow";
import type { BasicBlock } from "../src/analysis/cfg";

function block(start: number, successors: number[] = []): BasicBlock {
  return {
    id: start,
    start,
    end: start,
    instructions: [],
    successors
  };
}

function setEquals(left: ReadonlySet<number>, right: ReadonlySet<number>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

function union(states: readonly ReadonlySet<number>[]): ReadonlySet<number> {
  return new Set(states.flatMap((state) => [...state]));
}

describe("solveDataFlow", () => {
  it("solves a forward problem across a branch and join", () => {
    const blocks = [block(0, [1, 2]), block(1, [3]), block(2, [3]), block(3)];
    const result = solveDataFlow(blocks, {
      direction: "forward",
      initialState: new Set<number>(),
      boundaryStates: new Map([[0, new Set<number>([0])]]),
      meet: union,
      transfer: (current, input) => new Set([...input, current.start]),
      equals: setEquals
    });

    expect([...result.inStates.get(3)!].sort()).toEqual([0, 1, 2]);
    expect([...result.outStates.get(3)!].sort()).toEqual([0, 1, 2, 3]);
    expect(result.reachableBlockStarts).toEqual([0, 1, 2, 3]);
  });

  it("propagates changes around a forward loop", () => {
    const blocks = [block(0, [1]), block(1, [2]), block(2, [1, 3]), block(3)];
    const result = solveDataFlow(blocks, {
      direction: "forward",
      initialState: new Set<number>(),
      boundaryStates: new Map([[0, new Set<number>([0])]]),
      meet: union,
      transfer: (current, input) => new Set([...input, current.start]),
      equals: setEquals
    });

    expect([...result.inStates.get(3)!].sort()).toEqual([0, 1, 2]);
  });

  it("solves a backward problem from exit boundaries", () => {
    const blocks = [block(0, [1]), block(1, [2]), block(2)];
    const result = solveDataFlow(blocks, {
      direction: "backward",
      initialState: new Set<number>(),
      boundaryStates: new Map([[2, new Set<number>([2])]]),
      meet: union,
      transfer: (current, output) => new Set([...output, current.start]),
      equals: setEquals
    });

    expect([...result.inStates.get(0)!].sort()).toEqual([0, 1, 2]);
    expect([...result.outStates.get(0)!].sort()).toEqual([1, 2]);
  });

  it("excludes unreachable blocks from the solution", () => {
    const blocks = [block(0, [1]), block(1), block(2, [3]), block(3)];
    const result = solveDataFlow(blocks, {
      direction: "forward",
      initialState: new Set<number>(),
      meet: union,
      transfer: (current, input) => new Set([...input, current.start]),
      equals: setEquals
    });

    expect([...result.inStates.keys()]).toEqual([0, 1]);
    expect(result.reachableBlockStarts).toEqual([0, 1]);
  });

  it("does not mutate the supplied CFG", () => {
    const blocks = [block(0, [1]), block(1)];
    const original = structuredClone(blocks);

    solveDataFlow(blocks, {
      direction: "forward",
      initialState: new Set<number>(),
      meet: union,
      transfer: (current, input) => new Set([...input, current.start]),
      equals: setEquals
    });

    expect(blocks).toEqual(original);
  });

  it("returns empty maps for an empty CFG", () => {
    const result = solveDataFlow([], {
      direction: "forward",
      initialState: new Set<number>(),
      meet: union,
      transfer: (_current, input) => input,
      equals: setEquals
    });

    expect(result.inStates.size).toBe(0);
    expect(result.outStates.size).toBe(0);
    expect(result.reachableBlockStarts).toEqual([]);
  });
});
