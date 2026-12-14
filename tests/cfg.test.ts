import { describe, expect, it } from "vitest";
import {
  buildCFG,
  buildCFGWithDiagnostics
} from "../src/analysis/cfg";
import {
  decodeWords,
  validateJumpTargets
} from "../src/backends/standard/decoder";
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


describe("CFG boundary and topology", () => {
  const registry = getOpcodeRegistryForVersion(6);

  const abc = (opcode: number, c = 0) =>
    ((c & 0xff) << 24) | (opcode & 0xff);

  const ad = (opcode: number, d: number) =>
    (((d & 0xffff) << 16) | (opcode & 0xff)) >>> 0;

  it("handles empty bytecode", () => {
    const decoded = decodeWords([], registry);

    expect(decoded).toEqual([]);
    expect(buildCFG(decoded)).toEqual([]);
  });

  it("handles a single RETURN instruction", () => {
    const decoded = decodeWords([22], registry);
    const blocks = buildCFG(decoded);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].start).toBe(0);
    expect(blocks[0].successors).toEqual([]);
  });

  it("warns about out-of-range targets and creates no CFG edge", () => {
    const words = [
      ad(23, 50), // JUMP to PC 51
      22          // RETURN
    ];

    const decoded = decodeWords(words, registry);
    const warnings = validateJumpTargets(decoded, words.length);
    const blocks = buildCFG(decoded);

    expect(decoded[0].target).toBe(51);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("Out-of-bounds");
    expect(blocks.find(block => block.start === 0)?.successors).toEqual([]);
  });

  it("warns when a jump lands inside an AUX word", () => {
    const words = [
      ad(23, 1), // JUMP to PC 2
      abc(7),    // GETGLOBAL at PC 1, followed by AUX at PC 2
      0,         // AUX word
      22         // RETURN at PC 3
    ];

    const decoded = decodeWords(words, registry);
    const warnings = validateJumpTargets(decoded, words.length);
    const blocks = buildCFG(decoded);

    expect(decoded.map(ins => ins.pc)).toEqual([0, 1, 3]);
    expect(decoded[0].target).toBe(2);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("lands inside AUX word");
    expect(blocks.find(block => block.start === 0)?.successors).toEqual([]);
  });

  it("allows multiple branches to converge on the same block", () => {
    const decoded = decodeWords([
      ad(25, 3), // JUMPIF from PC 0 to PC 4
      ad(25, 2), // JUMPIF from PC 1 to PC 4
      0,         // NOP
      0,         // NOP
      22         // RETURN
    ], registry);

    const blocks = buildCFG(decoded);

    expect(blocks.find(block => block.start === 0)?.successors).toEqual([4, 1]);
    expect(blocks.find(block => block.start === 1)?.successors).toEqual([4, 2]);
    expect(blocks.find(block => block.start === 4)).toBeDefined();
  });

  it("preserves loop back-edges", () => {
    const decoded = decodeWords([
      ad(25, 1),  // JUMPIF from PC 0 to PC 2
      0,          // NOP
      ad(23, -3)  // JUMP from PC 2 back to PC 0
    ], registry);

    const blocks = buildCFG(decoded);

    expect(blocks.find(block => block.start === 0)?.successors).toEqual([2, 1]);
    expect(blocks.find(block => block.start === 2)?.successors).toEqual([0]);
  });

  it("keeps unreachable blocks represented in the CFG", () => {
    const decoded = decodeWords([
      ad(23, 1), // JUMP from PC 0 to PC 2
      22,        // RETURN at PC 1, unreachable
      22         // RETURN at PC 2
    ], registry);

    const blocks = buildCFG(decoded);
    const reachable = new Set<number>();
    const pending = [blocks[0].start];

    while (pending.length > 0) {
      const current = pending.pop()!;
      if (reachable.has(current)) continue;

      reachable.add(current);

      const block = blocks.find(item => item.start === current);
      if (block) pending.push(...block.successors);
    }

    expect(blocks.map(block => block.start)).toEqual([0, 1, 2]);
    expect(reachable.has(0)).toBe(true);
    expect(reachable.has(1)).toBe(false);
    expect(reachable.has(2)).toBe(true);
  });

  it("reports duplicate executable PCs without crashing", () => {
    const result = buildCFGWithDiagnostics([
      instruction(0, "next"),
      instruction(1, "next"),
      instruction(1, "return"),
      instruction(2, "return")
    ]);

    expect(result.diagnostics.some(item =>
      item.severity === "error" &&
      item.message.includes("Duplicate executable instruction PC 1")
    )).toBe(true);
    expect(result.blocks.length).toBeGreaterThan(0);
  });

  it("reports targets that are not executable instruction boundaries", () => {
    const result = buildCFGWithDiagnostics([
      instruction(0, "jump", 8),
      instruction(1, "return")
    ]);

    expect(result.diagnostics.some(item =>
      item.severity === "error" &&
      item.message.includes("not an executable instruction boundary")
    )).toBe(true);
  });

  it("rejects overlapping executable instruction ranges and preserves safe blocks", () => {
    const result = buildCFGWithDiagnostics([
      { ...instruction(0, "next"), size: 2 },
      instruction(1, "return"),
      instruction(2, "return")
    ]);

    expect(result.structurallyValid).toBe(false);
    expect(result.diagnostics.some(item =>
      item.severity === "error" &&
      item.message.includes("Instruction at PC 1 overlaps the instruction at PC 0")
    )).toBe(true);
    expect(result.blocks.flatMap(block =>
      block.instructions.map(item => item.pc)
    )).toEqual([0, 2]);
  });

  it("rejects unsafe PC, instruction-end, and target coordinates", () => {
    const unsafePC = buildCFGWithDiagnostics([
      instruction(Number.MAX_SAFE_INTEGER + 1, "return")
    ]);
    expect(unsafePC.structurallyValid).toBe(false);
    expect(unsafePC.diagnostics.some(item =>
      /Invalid executable instruction PC/.test(item.message)
    )).toBe(true);

    const unsafeEnd = buildCFGWithDiagnostics([
      { ...instruction(Number.MAX_SAFE_INTEGER, "return"), size: 1 }
    ]);
    expect(unsafeEnd.structurallyValid).toBe(false);
    expect(unsafeEnd.diagnostics.some(item =>
      /range end exceeds safe integer precision/.test(item.message)
    )).toBe(true);

    const unsafeTarget = buildCFGWithDiagnostics([
      instruction(0, "jump", Number.MAX_SAFE_INTEGER + 1)
    ]);
    expect(unsafeTarget.structurallyValid).toBe(false);
    expect(unsafeTarget.diagnostics.some(item =>
      /Invalid control-flow target PC/.test(item.message)
    )).toBe(true);
  });

  it("reports jumps into CAPTURE slots", () => {
    const result = buildCFGWithDiagnostics([
      instruction(0, "jump", 1),
      {
        ...instruction(1, "next"),
        name: "CAPTURE",
        isCaptureSlot: true,
        captureOwnerPC: 0
      },
      instruction(2, "return")
    ]);

    expect(result.diagnostics.some(item =>
      item.severity === "error" &&
      item.message.includes("enters a CAPTURE slot")
    )).toBe(true);
  });

  it("reports orphan CAPTURE descriptors", () => {
    const result = buildCFGWithDiagnostics([
      instruction(0, "next"),
      {
        ...instruction(1, "next"),
        name: "CAPTURE",
        isCaptureSlot: true
      },
      instruction(2, "return")
    ]);

    expect(result.diagnostics.some(item =>
      item.severity === "error" &&
      item.message.includes("Orphan CAPTURE descriptor")
    )).toBe(true);
  });

  it("reports unreachable blocks as informational, not structural errors", () => {
    const result = buildCFGWithDiagnostics([
      instruction(0, "jump", 2),
      instruction(1, "return"),
      instruction(2, "return")
    ]);

    const unreachableId = result.blocks.find(block => block.start === 1)?.id;

    expect(unreachableId).toBeDefined();
    expect(result.unreachableBlocks).toContain(unreachableId);
    expect(result.diagnostics.some(item =>
      item.severity === "info" &&
      item.message.includes("Unreachable basic block")
    )).toBe(true);
    expect(result.diagnostics.some(item =>
      item.severity === "error" &&
      item.message.includes("Unreachable basic block")
    )).toBe(false);
  });

});
