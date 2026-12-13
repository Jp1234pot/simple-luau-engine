import { describe, expect, it } from "vitest";
import { buildCFG, type BasicBlock } from "../src/analysis/cfg";
import { analyzeRegisters } from "../src/analysis/luau/register-analysis";
import { getRegisterEffects } from "../src/analysis/luau/register-effects";
import {
  buildSemanticInstructions,
  type SemanticInstruction
} from "../src/analysis/luau/semantic-instructions";
import type { Instruction, Prototype } from "../src/core/types";

function ins(
  pc: number,
  name: string,
  fields: Partial<Instruction> = {}
): Instruction {
  return {
    pc,
    word: 0,
    opcode: 0,
    name,
    encoding: "ABC",
    aux: [],
    size: 1,
    ...fields
  };
}

function proto(
  instructions: Instruction[],
  fields: Partial<Prototype> = {}
): Prototype {
  return {
    id: 0,
    name: "regression_root",
    maxStackSize: 8,
    numParams: 0,
    numUpvals: 2,
    instructions,
    constants: [],
    children: [],
    childIds: [],
    ...fields
  };
}

function capture(
  pc: number,
  ownerPC: number,
  kind: number,
  source: number
): Instruction {
  return ins(pc, "CAPTURE", {
    a: kind,
    b: source,
    isCaptureSlot: true,
    captureOwnerPC: ownerPC
  });
}

function child(id: number, numUpvals: number): Prototype {
  return {
    id,
    name: `child_${id}`,
    maxStackSize: 4,
    numUpvals,
    instructions: [],
    constants: [],
    children: []
  };
}

function semanticFor(root: Prototype): SemanticInstruction[] {
  return buildSemanticInstructions(root, [root, ...root.children]).instructions;
}

function fact(
  result: ReturnType<typeof analyzeRegisters>,
  pc: number
) {
  const found = result.instructionFacts.find((item) => item.pc === pc);
  if (!found) throw new Error(`Missing instruction facts for PC ${pc}`);
  return found;
}

describe("Luau semantic regression: closure captures and CFG boundaries", () => {
  it.each([
    ["NEWCLOSURE", "child-index"],
    ["DUPCLOSURE", "closure-constant"]
  ] as const)("consumes ordered LCT_VAL, LCT_REF and LCT_UPVAL descriptors for %s", (name, sourceKind) => {
    const closure = ins(0, name, { a: 4, d: 0 });
    const captures = [
      capture(1, 0, 0, 2), // LCT_VAL
      capture(2, 0, 1, 3), // LCT_REF
      capture(3, 0, 2, 1)  // LCT_UPVAL
    ];
    const root = proto([closure, ...captures], {
      numUpvals: 2,
      childIds: sourceKind === "child-index" ? [1] : [],
      constants: sourceKind === "closure-constant"
        ? [{ index: 0, kind: "closure", value: 1, raw: 1 }]
        : [],
      children: [child(1, 3)]
    });

    const built = buildSemanticInstructions(root, [root, ...root.children]);
    expect(built.warnings).toEqual([]);
    expect(built.instructions).toHaveLength(1);
    expect(built.instructions[0].kind).toBe("closure");
    expect(built.instructions[0].captures?.map((item) => item.a)).toEqual([0, 1, 2]);

    const effects = getRegisterEffects(closure, captures);
    expect(effects.ordered?.map((item) => item.kind)).toEqual([
      "write",
      "capture-value",
      "capture-reference",
      "capture-upvalue"
    ]);
    expect(effects.ordered?.[0].destinationRegister).toBe(4);
    expect(effects.capturedStorageReads).toEqual([{ kind: "fixed", start: 3, end: 4 }]);
  });

  it("processes the closure destination write before its capture descriptors", () => {
    const root = proto([
      ins(0, "LOADN", { a: 4 }),
      ins(1, "NEWCLOSURE", { a: 4, d: 0 }),
      capture(2, 1, 0, 4),
      ins(3, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });
    const semantic = semanticFor(root);
    const result = analyzeRegisters(root, buildCFG(root.instructions), semantic);

    expect(fact(result, 1).definitions).toContain(4);
    expect(result.defUse).toContainEqual({
      register: 4,
      instructionPC: 1,
      reachingDefinitions: [1]
    });
  });

  it("reports truncated closure capture sequences", () => {
    const root = proto([
      ins(0, "NEWCLOSURE", { a: 2, d: 0 }),
      capture(1, 0, 0, 1),
      ins(2, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], {
      childIds: [1],
      children: [child(1, 2)]
    });

    const result = buildSemanticInstructions(root, [root, ...root.children]);
    expect(result.instructions[0].captures).toHaveLength(1);
    expect(result.warnings.some((warning) => /Missing or mismatched capture descriptor/.test(warning.message))).toBe(true);
  });

  it("diagnoses invalid capture kinds and out-of-range sources", () => {
    const root = proto([
      ins(0, "NEWCLOSURE", { a: 2, d: 0 }),
      capture(1, 0, 3, 99)
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(result.diagnostics.some((warning) => /Invalid closure capture kind 3/.test(warning.message))).toBe(true);
  });

  it("reports orphan CAPTURE words instead of silently discarding them", () => {
    const root = proto([
      capture(0, 99, 0, 1),
      ins(1, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ]);
    const result = buildSemanticInstructions(root, [root]);

    expect(result.warnings.some((warning) => /orphan|unowned|unconsumed.*CAPTURE/i.test(warning.message))).toBe(true);
  });

  it("rejects jumps into capture slots and keeps capture words out of executable CFG blocks", () => {
    const root = proto([
      ins(0, "JUMP", { target: 2, controlFlow: "jump" }),
      ins(1, "NEWCLOSURE", { a: 2, d: 0 }),
      capture(2, 1, 0, 3),
      ins(3, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });
    const semantic = buildSemanticInstructions(root, [root, ...root.children]);
    const blocks = buildCFG(root.instructions);

    expect(semantic.warnings.some((warning) => /enters a closure capture slot/.test(warning.message))).toBe(true);
    expect(blocks.flatMap((block) => block.instructions).some((item) => item.isCaptureSlot)).toBe(false);
    expect(blocks.find((block) => block.start === 0)?.successors).toEqual([]);
  });
});

describe("Luau semantic regression: FASTCALL and FASTCALL3", () => {
  function fastcallFixture(continuationPC = 4) {
    const fast = ins(0, "FASTCALL3", {
      b: 7,
      aux: [0x0201, 0x7f7f],
      controlFlow: "fastcall",
      target: continuationPC,
      fastcallCallPC: 3,
      fastcallContinuationPC: continuationPC
    });
    const fallbackSetup = ins(1, "MOVE", { a: 5, b: 6 });
    const fallbackNop = ins(2, "NOP");
    const call = ins(3, "CALL", { a: 0, b: 4, c: 2 });
    const continuation = ins(4, "RETURN", { a: 0, b: 1, controlFlow: "return" });
    const root = proto([fast, fallbackSetup, fallbackNop, call, continuation]);
    return { root, fast, fallbackSetup, call, continuation };
  }

  it("pairs FASTCALL with CALL but records the post-CALL continuation separately", () => {
    const { root, call } = fastcallFixture();
    const bundle = semanticFor(root)[0];

    expect(bundle.kind).toBe("fastcall");
    expect(bundle.pairedCall).toBe(call);
    expect(bundle.pairedCall?.pc).toBe(3);
    expect(bundle.fastSuccessContinuationPC).toBe(4);
    expect(bundle.fastSuccessContinuationPC).not.toBe(bundle.pairedCall?.pc);
    expect(bundle.fallbackSpan).toEqual({ start: 1, end: 4 });
  });

  it("decodes FASTCALL3's two packed AUX register indices from AUX[0] only", () => {
    const { fast, call } = fastcallFixture();
    const effects = getRegisterEffects(fast, [], call).fastSuccess;

    expect(effects?.reads).toEqual([
      { kind: "fixed", start: 7, end: 8 },
      { kind: "fixed", start: 1, end: 2 },
      { kind: "fixed", start: 2, end: 3 }
    ]);
    expect(effects?.reads.some((range) => range.start === 0x7f)).toBe(false);
  });

  it("keeps fast-success argument reads and result writes separate from fallback setup reads", () => {
    const { root, fast } = fastcallFixture();
    const semantic = semanticFor(root);
    const result = analyzeRegisters(root, buildCFG(root.instructions), semantic);

    expect(fact(result, 0).uses).toEqual([1, 2, 7]);
    expect(fact(result, 0).definitions).toContain(0);
    expect(fact(result, 1).uses).toEqual([6]);
    expect(fact(result, 3).uses).toEqual([0, 1, 2, 3]);
    expect(semantic[0].raw).toBe(fast);
    expect(result.diagnostics.filter((warning) => warning.severity === "error")).toEqual([]);
  });

  it("warns when FASTCALL has no paired CALL", () => {
    const root = proto([
      ins(0, "FASTCALL", { controlFlow: "fastcall", target: 2 }),
      ins(1, "NOP"),
      ins(2, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ]);
    const result = buildSemanticInstructions(root, [root]);

    expect(result.warnings.some((warning) => /Unpaired FASTCALL/.test(warning.message))).toBe(true);
  });

  it("rejects a FASTCALL target that resolves to a non-CALL instruction", () => {
    const root = proto([
      ins(0, "FASTCALL1", { fastcallCallPC: 1, controlFlow: "fastcall", target: 3 }),
      ins(1, "MOVE", { a: 1, b: 2 }),
      ins(2, "CALL", { a: 0, b: 1, c: 1 }),
      ins(3, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ]);
    const result = buildSemanticInstructions(root, [root]);

    expect(result.warnings.some((warning) => /Unpaired FASTCALL1/.test(warning.message))).toBe(true);
  });

  it("diagnoses a misaligned post-CALL continuation", () => {
    const { root } = fastcallFixture(5);
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(result.diagnostics.some((warning) => /continuation does not follow its paired CALL/.test(warning.message))).toBe(true);
    expect(result.diagnostics.some((warning) => /inconsistent fallback\/continuation boundaries/.test(warning.message))).toBe(true);
  });

  it("warns when the encoded paired CALL PC does not exist", () => {
    const root = proto([
      ins(0, "FASTCALL2", { fastcallCallPC: 99, controlFlow: "fastcall", target: 2 }),
      ins(1, "NOP"),
      ins(2, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ]);
    const result = buildSemanticInstructions(root, [root]);

    expect(result.warnings.some((warning) => /Unpaired FASTCALL2/.test(warning.message))).toBe(true);
  });
});

describe("Luau semantic regression: variadic top state, loops and upvalues", () => {
  it("models GETVARARGS, CALL, RETURN and SETLIST runtime-top transitions", () => {
    expect(getRegisterEffects(ins(0, "GETVARARGS", { a: 2, b: 0 })).topState).toBe("produce-runtime-top");
    expect(getRegisterEffects(ins(0, "CALL", { a: 2, b: 0, c: 0 })).topState).toBe("consume-and-restore-runtime-top");
    expect(getRegisterEffects(ins(0, "RETURN", { a: 2, b: 0 })).topState).toBe("consume-runtime-top");
    expect(getRegisterEffects(ins(0, "SETLIST", { a: 0, b: 2, c: 0 })).topState).toBe("consume-and-restore-runtime-top");
  });

  it("clamps runtime-top reads and writes to maxStackSize", () => {
    const root = proto([
      ins(0, "GETVARARGS", { a: 6, b: 0 }),
      ins(1, "CALL", { a: 6, b: 0, c: 0 }),
      ins(2, "RETURN", { a: 6, b: 0, controlFlow: "return" })
    ], { maxStackSize: 8 });
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(fact(result, 0).definitions).toEqual([6, 7]);
    expect(fact(result, 1).uses).toEqual([6, 7]);
    expect(fact(result, 1).definitions).toEqual([6, 7]);
    expect(fact(result, 2).uses).toEqual([6, 7]);
    expect(result.diagnostics.some((warning) => /clamped to maxStackSize/.test(warning.message))).toBe(false);
  });

  it("clamps SETLIST's runtime-top value range while preserving the table register read", () => {
    const root = proto([
      ins(0, "SETLIST", { a: 0, b: 6, c: 0 }),
      ins(1, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], { maxStackSize: 8 });
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(fact(result, 0).uses).toEqual([0, 6, 7]);
  });

  it("converges liveness and reaching definitions across a branch and loop back-edge", () => {
    const root = proto([
      ins(0, "LOADN", { a: 1 }),
      ins(1, "JUMPIF", { a: 0, target: 4, controlFlow: "conditional" }),
      ins(2, "LOADN", { a: 1 }),
      ins(3, "JUMP", { target: 1, controlFlow: "jump" }),
      ins(4, "MOVE", { a: 2, b: 1 }),
      ins(5, "RETURN", { a: 2, b: 2, controlFlow: "return" })
    ]);
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(result.iterations.liveness).toBeGreaterThan(1);
    expect(result.iterations.reachingDefinitions).toBeGreaterThan(1);
    expect(fact(result, 4).reachingDefinitionsBefore[1]).toEqual([0, 2]);
    expect(fact(result, 1).liveBefore).toContain(0);
  });

  it("unions possibly-open REF captures from only one predecessor at a join", () => {
    const root = proto([
      ins(0, "JUMPIF", { a: 0, target: 5, controlFlow: "conditional" }),
      ins(1, "NEWCLOSURE", { a: 4, d: 0 }),
      capture(2, 1, 1, 2),
      ins(3, "JUMP", { target: 5, controlFlow: "jump" }),
      ins(4, "NOP"),
      ins(5, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });
    const blocks = buildCFG(root.instructions);
    const join = blocks.find((block) => block.start === 5)!;
    const result = analyzeRegisters(root, blocks, semanticFor(root));

    expect(result.possiblyOpenRefsIn[join.id]).toEqual([2]);
  });

  it("closes REF captures at and above CLOSEUPVALS A", () => {
    const root = proto([
      ins(0, "NEWCLOSURE", { a: 4, d: 0 }),
      capture(1, 0, 1, 2),
      ins(2, "CLOSEUPVALS", { a: 2 }),
      ins(3, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(fact(result, 2).openRefsBefore).toEqual([2]);
    expect(fact(result, 2).openRefsAfter).toEqual([]);
    expect(result.possiblyOpenRefsOut[0]).toEqual([]);
    expect(result.safeReuseAfterPC[2]).toContain(2);
  });

  it("models indirect CALL clobbers only for currently open REF captures", () => {
    const root = proto([
      ins(0, "NEWCLOSURE", { a: 4, d: 0 }),
      capture(1, 0, 1, 2),
      ins(2, "CALL", { a: 0, b: 1, c: 1 }),
      ins(3, "MOVE", { a: 3, b: 2 }),
      ins(4, "RETURN", { a: 3, b: 2, controlFlow: "return" })
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(fact(result, 2).definitions).toContain(2);
    expect(result.defUse).toContainEqual({
      register: 2,
      instructionPC: 3,
      reachingDefinitions: [2]
    });
  });

  it("prevents reuse while a REF capture is open and permits reuse after closing it", () => {
    const root = proto([
      ins(0, "NEWCLOSURE", { a: 4, d: 0 }),
      capture(1, 0, 1, 2),
      ins(2, "CLOSEUPVALS", { a: 2 }),
      ins(3, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(result.safeReuseAfterPC[0]).not.toContain(2);
    expect(result.safeReuseAfterPC[2]).toContain(2);
  });
});
