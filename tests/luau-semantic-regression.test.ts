import { describe, expect, it } from "vitest";
import { buildCFG, type BasicBlock } from "../src/analysis/cfg";
import { analyzeRegisters } from "../src/analysis/luau/register-analysis";
import { getRegisterEffects } from "../src/analysis/luau/register-effects";
import {
  buildSemanticInstructions,
  type SemanticInstruction
} from "../src/analysis/luau/semantic-instructions";
import { bindPrototypeInstructionMetadata } from "../src/backends/standard/decoder";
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
  it("consumes ordered LCT_VAL, LCT_REF and LCT_UPVAL descriptors for NEWCLOSURE", () => {
    const closure = ins(0, "NEWCLOSURE", { a: 4, d: 0 });
    const captures = [capture(1, 0, 0, 2), capture(2, 0, 1, 3), capture(3, 0, 2, 1)];
    const root = proto([closure, ...captures], { childIds: [1], children: [child(1, 3)] });
    const built = buildSemanticInstructions(root, [root, ...root.children]);
    expect(built.warnings).toEqual([]);
    expect(built.instructions[0].captures?.map((item) => item.a)).toEqual([0, 1, 2]);
    expect(built.instructions[0].captureValidation).toBe("valid");
    const effects = getRegisterEffects(closure, captures);
    expect(effects.ordered?.map((item) => item.kind)).toEqual([
      "write", "capture-value", "capture-reference", "capture-upvalue"
    ]);
    expect(effects.ordered?.[0].destinationRegister).toBe(4);
    expect(effects.capturedStorageReads).toEqual([{ kind: "fixed", start: 3, end: 4 }]);
  });

  it("accepts value/upvalue captures but rejects LCT_REF for DUPCLOSURE", () => {
    const closure = ins(0, "DUPCLOSURE", { a: 4, d: 0 });
    const captures = [capture(1, 0, 0, 2), capture(2, 0, 2, 1)];
    const root = proto([closure, ...captures], {
      constants: [{ index: 0, kind: "closure", value: 1, raw: 1 }],
      children: [child(1, 2)]
    });
    const built = buildSemanticInstructions(root, [root, ...root.children]);
    expect(built.warnings).toEqual([]);
    expect(built.instructions[0].captures?.map((item) => item.a)).toEqual([0, 2]);
    const illegal = capture(1, 0, 1, 2);
    const invalidRoot = proto([closure, illegal], {
      constants: [{ index: 0, kind: "closure", value: 1, raw: 1 }],
      children: [child(1, 1)]
    });
    const invalid = buildSemanticInstructions(invalidRoot, [invalidRoot, ...invalidRoot.children]);
    expect(invalid.instructions[0].captures).toEqual([]);
    expect(invalid.warnings.some((warning) => /cannot use LCT_REF/.test(warning.message))).toBe(true);
    expect(getRegisterEffects(closure, [illegal]).ordered).toEqual([
      { kind: "write", range: { kind: "fixed", start: 4, end: 5 }, destinationRegister: 4 }
    ]);
  });

  it("rejects non-CAPTURE words and descriptors without valid ownership", () => {
    const closure = ins(0, "NEWCLOSURE", { a: 4, d: 0 });
    const wrongName = ins(1, "MOVE", { a: 0, b: 2, isCaptureSlot: true, captureOwnerPC: 0 });
    const root = proto([closure, wrongName], { childIds: [1], children: [child(1, 1)] });
    const built = buildSemanticInstructions(root, [root, ...root.children]);
    expect(built.instructions[0].captures).toEqual([]);
    expect(built.warnings.some((warning) => /non-CAPTURE/.test(warning.message))).toBe(true);
    expect(getRegisterEffects(closure, [wrongName]).ordered).toEqual([
      { kind: "write", range: { kind: "fixed", start: 4, end: 5 }, destinationRegister: 4 }
    ]);
    expect(getRegisterEffects(closure, [capture(1, 99, 0, 2)]).ordered).toHaveLength(1);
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
    expect(result.instructions[0].captureValidation).toBe("incomplete");
    expect(result.warnings.some((warning) => /Missing.*mismatched capture descriptor/.test(warning.message))).toBe(true);

    const analysis = analyzeRegisters(root, buildCFG(root.instructions), result.instructions);
    expect(analysis.instructionFacts).toEqual([]);
    expect(analysis.blockLiveness).toEqual({});
    expect(analysis.possiblyOpenRefsIn).toEqual({});
    expect(analysis.possiblyOpenRefsOut).toEqual({});
    expect(analysis.safeReuseAfterPC).toEqual({});
    expect(analysis.diagnostics.some((warning) =>
      /not semantically valid/.test(warning.message)
    )).toBe(true);
  });

  it("diagnoses invalid capture kinds and out-of-range sources", () => {
    const root = proto([
      ins(0, "NEWCLOSURE", { a: 2, d: 0 }),
      capture(1, 0, 3, 99)
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });
    const semantic = buildSemanticInstructions(root, [root, ...root.children]);
    analyzeRegisters(root, buildCFG(root.instructions), semantic.instructions);

    expect(semantic.warnings.some((warning) => /Invalid CAPTURE kind\/source/.test(warning.message))).toBe(true);
    expect(semantic.instructions[0].captureValidation).toBe("invalid");
  });

  it("fails closed when a closure instruction has no semantic bundle", () => {
    const root = proto([
      ins(0, "NEWCLOSURE", { a: 2, d: 0 }),
      capture(1, 0, 0, 1),
      ins(2, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], {
      childIds: [1],
      children: [child(1, 1)]
    });

    const result = analyzeRegisters(root, buildCFG(root.instructions), []);

    expect(result.instructionFacts).toEqual([]);
    expect(result.safeReuseAfterPC).toEqual({});
    expect(result.diagnostics.some((warning) =>
      /missing its required semantic bundle/.test(warning.message)
    )).toBe(true);
  });

  it("marks unresolved closure capture counts as unknown", () => {
    const root = proto([
      ins(0, "NEWCLOSURE", { a: 2, d: 0 })
    ]);

    const result = buildSemanticInstructions(root, [root]);

    expect(result.instructions[0].captureValidation).toBe("unknown");
    expect(result.warnings.some((warning) =>
      /Unable to resolve capture count/.test(warning.message)
    )).toBe(true);
  });

  it("reports orphan CAPTURE words instead of silently discarding them", () => {
    const root = proto([
      capture(0, 99, 0, 1),
      ins(1, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ]);
    const result = buildSemanticInstructions(root, [root]);

    expect(result.warnings.some((warning) => /orphan|unowned|unconsumed.*CAPTURE/i.test(warning.message))).toBe(true);
  });

  it("rejects branch targets that land inside an instruction AUX word", () => {
    const root = proto([
      ins(0, "JUMP", { target: 2, controlFlow: "jump" }),
      ins(1, "LOADKX", { a: 3, size: 2 }),
      ins(3, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ]);
    const semantic = buildSemanticInstructions(root, [root]);
    const blocks = buildCFG(root.instructions);
    expect(semantic.warnings.some((warning) => /not an executable instruction boundary/.test(warning.message))).toBe(true);
    expect(blocks.find((block) => block.start === 0)?.successors).toEqual([]);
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

  it("takes FASTCALL2's second register from the low AUX byte, not the paired CALL", () => {
    const fast = ins(0, "FASTCALL2", {
      b: 5, aux: [0x1234], controlFlow: "fastcall",
      fastcallCallPC: 2, fastcallContinuationPC: 3, target: 3
    });
    const call = ins(2, "CALL", { a: 0, b: 3, c: 2, aux: [0xabcd] });
    expect(getRegisterEffects(fast, [], call).fastSuccess?.reads).toEqual([
      { kind: "fixed", start: 5, end: 6 },
      { kind: "fixed", start: 0x34, end: 0x35 }
    ]);
  });

  it("does not expose an aggregate FASTCALL fallback effect", () => {
    const { fast, call } = fastcallFixture();
    const effects = getRegisterEffects(fast, [], call);
    expect(effects.fastSuccess).toBeDefined();
    expect("fallback" in effects).toBe(false);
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
    expect(result.instructionFacts).toEqual([]);
    expect(result.safeReuseAfterPC).toEqual({});
  });

  it("marks a misaligned continuation invalid and suppresses fast-success effects", () => {
    const { root, fast } = fastcallFixture(5);
    const semantic = semanticFor(root);

    expect(semantic[0].fastcallValidation).toBe("invalid");
    expect(
      getRegisterEffects(fast, [], semantic[0].pairedCall).fastSuccess
    ).toBeDefined();
    expect(
      getRegisterEffects(
        fast,
        [],
        semantic[0].fastcallValidation === "valid" ? semantic[0].pairedCall : undefined
      ).fastSuccess
    ).toBeUndefined();
  });

  it("rejects a fallback span containing an unrelated CALL", () => {
    const root = proto([
      ins(0, "FASTCALL", {
        controlFlow: "fastcall",
        target: 5,
        fastcallCallPC: 4,
        fastcallContinuationPC: 5
      }),
      ins(1, "MOVE", { a: 5, b: 6 }),
      ins(2, "CALL", { a: 1, b: 2, c: 1 }),
      ins(3, "NOP"),
      ins(4, "CALL", { a: 0, b: 2, c: 1 }),
      ins(5, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ]);
    const semantic = semanticFor(root);

    expect(semantic[0].fastcallValidation).toBe("invalid");
    expect(semantic[0].pairedCall?.pc).toBe(4);
    expect(semantic[0].warnings).toBeUndefined();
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

  it("rejects fixed register ranges that exceed maxStackSize", () => {
    const root = proto([
      ins(0, "FORNPREP", { a: 1 })
    ], { maxStackSize: 3 });
    const result = analyzeRegisters(root, buildCFG(root.instructions), semanticFor(root));

    expect(result.instructionFacts).toEqual([]);
    expect(result.safeReuseAfterPC).toEqual({});
    expect(result.diagnostics.some((warning) =>
      warning.severity === "error" &&
      /Register range \[1, 4\) exceeds maxStackSize 3/.test(warning.message)
    )).toBe(true);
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

  it("uses FORGLOOP AUX[0] low byte as the exact output-variable count", () => {
    const effects = getRegisterEffects(ins(0, "FORGLOOP", { a: 2, aux: [0x80000002] }));
    expect(effects.reads).toEqual([{ kind: "fixed", start: 2, end: 5 }]);
    expect(effects.writes).toEqual([
      { kind: "fixed", start: 4, end: 5 },
      { kind: "fixed", start: 5, end: 7 }
    ]);
    expect(effects.indirectClobber).toBe("open-ref-upvalues");
  });

  it.each(["FORGPREP_INEXT", "FORGPREP_NEXT"] as const)(
    "models %s setup without treating the loop body variable as an operand",
    (name) => {
      const effects = getRegisterEffects(ins(0, name, { a: 2 }));
      expect(effects.reads).toEqual([{ kind: "fixed", start: 2, end: 5 }]);
      expect(effects.writes).toEqual([
        { kind: "fixed", start: 2, end: 3 },
        { kind: "fixed", start: 4, end: 5 }
      ]);
      expect(effects.indirectClobber).toBe("none");
    }
  );

  it("keeps FORGPREP and numeric-for preparation writes inside their control registers", () => {
    const generic = getRegisterEffects(ins(0, "FORGPREP", { a: 1 }));
    expect(generic.reads).toEqual([{ kind: "fixed", start: 1, end: 2 }]);
    expect(generic.writes).toEqual([{ kind: "fixed", start: 1, end: 4 }]);
    const numeric = getRegisterEffects(ins(0, "FORNPREP", { a: 1 }));
    expect(numeric.reads).toEqual([{ kind: "fixed", start: 1, end: 4 }]);
    expect(numeric.writes).toEqual([{ kind: "fixed", start: 1, end: 4 }]);
    const next = getRegisterEffects(ins(0, "FORNLOOP", { a: 1 }));
    expect(next.writes).toEqual([{ kind: "fixed", start: 3, end: 4 }]);
  });

  it("converges MULTRET top ranges through a loop without exceeding maxStackSize", () => {
    const root = proto([
      ins(0, "GETVARARGS", { a: 4, b: 0 }),
      ins(1, "CALL", { a: 4, b: 0, c: 0 }),
      ins(2, "SETLIST", { a: 1, b: 4, c: 0 }),
      ins(3, "JUMPIF", { a: 0, target: 1, controlFlow: "conditional" }),
      ins(4, "RETURN", { a: 0, b: 0, controlFlow: "return" })
    ], { maxStackSize: 8, isVararg: true });
    const semantic = buildSemanticInstructions(root, [root]);
    const result = analyzeRegisters(root, buildCFG(root.instructions), semantic.instructions);
    expect(result.iterations.liveness).toBeGreaterThan(1);
    expect(result.iterations.reachingDefinitions).toBeGreaterThan(1);
    expect(semantic.instructions.map((item) => item.topState?.[0]?.kind)).toEqual([
      "produce-varargs",
      "consume-top-arguments",
      "consume-list-values-and-restore-top",
      undefined,
      "consume-return-values"
    ]);
    expect(fact(result, 1).uses).toEqual([4, 5, 6, 7]);
    expect(fact(result, 2).uses).toEqual([1, 4, 5, 6, 7]);
    expect(result.diagnostics.some((warning) => /outside maxStackSize/.test(warning.message))).toBe(false);
  });

  it("keeps malformed DUPCLOSURE REF descriptors reserved and diagnostic", () => {
    const root = proto([
      ins(0, "DUPCLOSURE", { a: 2, d: 0 }),
      ins(1, "CAPTURE", { a: 1, b: 3 }),
      ins(2, "RETURN", { a: 0, b: 1, controlFlow: "return" })
    ], {
      constants: [{ index: 0, kind: "closure", value: 1, raw: 1 }],
      children: [child(1, 1)]
    });
    const bound = bindPrototypeInstructionMetadata(root, [root, ...root.children]);
    expect(bound.instructions[1].isCaptureSlot).toBe(true);
    expect(bound.instructions[1].captureOwnerPC).toBe(0);
    expect(bound.warnings.some((warning) => /cannot use LCT_REF/.test(warning.message))).toBe(true);
    const semantic = buildSemanticInstructions(
      { ...root, instructions: bound.instructions },
      [root, ...root.children]
    );
    expect(semantic.instructions[0].captures).toEqual([]);
    expect(semantic.warnings.some((warning) => /cannot use LCT_REF/.test(warning.message))).toBe(true);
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
