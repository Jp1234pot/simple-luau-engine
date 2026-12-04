import { describe, expect, it } from "vitest";
import {
  analyzeReachability
} from "../src/analysis/reachability";
import type { BasicBlock } from "../src/analysis/cfg";

function block(
  start: number,
  successors: number[] = []
): BasicBlock {
  return {
    id: start,
    start,
    end: start,
    instructions: [],
    successors
  };
}

describe("analyzeReachability", () => {
  it("returns empty results for an empty CFG", () => {
    expect(analyzeReachability([])).toEqual({
      reachableBlockStarts: [],
      unreachableBlockStarts: []
    });
  });

  it("reaches every block in a linear CFG", () => {
    const blocks = [
      block(0, [1]),
      block(1, [2]),
      block(2)
    ];

    expect(analyzeReachability(blocks)).toEqual({
      reachableBlockStarts: [0, 1, 2],
      unreachableBlockStarts: []
    });
  });

  it("reaches both paths of a conditional branch", () => {
    const blocks = [
      block(0, [2, 1]),
      block(1, [3]),
      block(2, [3]),
      block(3)
    ];

    expect(analyzeReachability(blocks)).toEqual({
      reachableBlockStarts: [0, 1, 2, 3],
      unreachableBlockStarts: []
    });
  });

  it("handles loops without visiting blocks repeatedly", () => {
    const blocks = [
      block(0, [1]),
      block(1, [2]),
      block(2, [0])
    ];

    expect(analyzeReachability(blocks)).toEqual({
      reachableBlockStarts: [0, 1, 2],
      unreachableBlockStarts: []
    });
  });

  it("classifies unreachable blocks without removing them", () => {
    const blocks = [
      block(0, [1]),
      block(1),
      block(2, [3]),
      block(3)
    ];

    expect(analyzeReachability(blocks)).toEqual({
      reachableBlockStarts: [0, 1],
      unreachableBlockStarts: [2, 3]
    });

    expect(blocks).toHaveLength(4);
  });

  it("ignores successor references that do not exist", () => {
    const blocks = [
      block(0, [1, 99]),
      block(1)
    ];

    expect(analyzeReachability(blocks)).toEqual({
      reachableBlockStarts: [0, 1],
      unreachableBlockStarts: []
    });
  });

  it("preserves the input CFG", () => {
    const blocks = [
      block(0, [1]),
      block(1),
      block(2)
    ];

    const original = structuredClone(blocks);

    analyzeReachability(blocks);

    expect(blocks).toEqual(original);
  });
});
