import { describe, expect, it } from "vitest";
import { buildCFG } from "../src/analysis/cfg";
import { decodeWords } from "../src/backends/standard/decoder";
import { getOpcodeRegistryForVersion } from "../src/core/registry";
import type { Instruction } from "../src/core/types";

type TestControlFlow =
  | "next"
  | "jump"
  | "conditional"
  | "return"
  | "skip"
  | "fastcall";

type CFGTestInstruction = Instruction & {
  controlFlow: TestControlFlow;
};

function instruction(
  pc: number,
  controlFlow: TestControlFlow,
  target?: number
): CFGTestInstruction {
  return {
    pc,
    word: 0,
    opcode: 0,
    name: controlFlow.toUpperCase(),
    encoding: "ABC",
    aux: [],
    size: 1,
    controlFlow,
    ...(target === undefined ? {} : { target })
  };
}

describe("buildCFG control flow", () => {
  it("gives unconditional jumps only their target successor", () => {
    for (const name of ["JUMP", "JUMPBACK", "JUMPX", "FORGPREP"]) {
      const blocks = buildCFG([
        { ...instruction(0, "jump", 2), name },
        instruction(1, "next"),
        instruction(2, "next")
      ]);

      expect(blocks.find(block => block.start === 0)?.successors).toEqual([2]);
    }
  });

  it("gives conditional branches both target and fallthrough successors", () => {
    const blocks = buildCFG([
      instruction(0, "conditional", 2),
      instruction(1, "next"),
      instruction(2, "next")
    ]);

    expect(blocks.find(block => block.start === 0)?.successors).toEqual([2, 1]);
  });

  it("gives LOADB with a skip offset only its skip-target successor", () => {
    const blocks = buildCFG([
      { ...instruction(0, "skip", 2), name: "LOADB" },
      instruction(1, "next"),
      instruction(2, "next")
    ]);

    expect(blocks.find(block => block.start === 0)?.successors).toEqual([2]);
  });

  it("lets LOADB without a skip offset fall through", () => {
    const blocks = buildCFG([
      { ...instruction(0, "skip"), name: "LOADB" },
      instruction(1, "next")
    ]);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].instructions.map(ins => ins.pc)).toEqual([0, 1]);
  });

  it("gives FASTCALL both its fast path and fallback successors", () => {
    const blocks = buildCFG([
      instruction(0, "fastcall", 2),
      instruction(1, "next"),
      instruction(2, "next")
    ]);

    expect(blocks.find(block => block.start === 0)?.successors).toEqual([2, 1]);
  });

  it("gives RETURN no successors", () => {
    const blocks = buildCFG([
      instruction(0, "return"),
      instruction(1, "next")
    ]);

    expect(blocks.find(block => block.start === 0)?.successors).toEqual([]);
  });

  it("keeps ordinary instructions connected by fallthrough", () => {
    const blocks = buildCFG([
      instruction(0, "next"),
      instruction(1, "next")
    ]);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].successors).toEqual([]);
  });
});

describe("decoded bytecode to CFG integration", () => {
  const registry = getOpcodeRegistryForVersion(6);

  const abc = (opcode: number, c = 0) =>
    ((c & 0xff) << 24) | (opcode & 0xff);

  const ad = (opcode: number, d: number) =>
    ((d & 0xffff) << 16) | (opcode & 0xff);

  it("connects a decoded JUMP only to its target", () => {
    const decoded = decodeWords([
      ad(23, 1), // JUMP to PC 2
      0,         // NOP
      22         // RETURN
    ], registry);

    const blocks = buildCFG(decoded);

    expect(decoded[0].name).toBe("JUMP");
    expect(decoded[0].target).toBe(2);
    expect(blocks.find(block => block.start === 0)?.successors).toEqual([2]);
  });

  it("connects a decoded conditional jump to its target and fallthrough", () => {
    const decoded = decodeWords([
      ad(25, 1), // JUMPIF to PC 2
      0,         // NOP
      22         // RETURN
    ], registry);

    const blocks = buildCFG(decoded);

    expect(decoded[0].name).toBe("JUMPIF");
    expect(decoded[0].target).toBe(2);
    expect(blocks.find(block => block.start === 0)?.successors).toEqual([2, 1]);
  });

  it("connects decoded LOADB to its skip target", () => {
    const decoded = decodeWords([
      abc(3, 2), // LOADB, skip 2 instructions
      0,         // NOP
      0,         // NOP
      22         // RETURN
    ], registry);

    const blocks = buildCFG(decoded);

    expect(decoded[0].name).toBe("LOADB");
    expect(decoded[0].target).toBe(3);
    expect(blocks.find(block => block.start === 0)?.successors).toEqual([3]);
  });

  it("connects decoded FASTCALL to its fast path and fallback", () => {
    const decoded = decodeWords([
      abc(68, 2), // FASTCALL, fast path target PC 4
      0,          // Fallback instruction
      0,          // NOP
      0,          // NOP
      22          // RETURN
    ], registry);

    const blocks = buildCFG(decoded);

    expect(decoded[0].name).toBe("FASTCALL");
    expect(decoded[0].target).toBe(4);
    expect(blocks.find(block => block.start === 0)?.successors).toEqual([4, 1]);
  });
});
