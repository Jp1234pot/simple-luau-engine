import { describe, expect, it } from "vitest";
import type { Instruction, Prototype, PrototypeAnalysis } from "../src/core/types";
import { buildCFG } from "../src/analysis/cfg";
import { analyzeRegisters } from "../src/analysis/luau/register-analysis";
import { getRegisterEffects } from "../src/analysis/luau/register-effects";
import { buildSemanticInstructions } from "../src/analysis/luau/semantic-instructions";
import { liftPrototypeToIR } from "../src/decompiler/lifter";

function ins(name: string, pc: number, fields: Partial<Instruction> = {}): Instruction {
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

function makeAnalysis(proto: Prototype): PrototypeAnalysis {
  const blocks = buildCFG(proto.instructions);
  const semantic = buildSemanticInstructions(proto, [proto, ...proto.children]);
  const registerAnalysis = analyzeRegisters(proto, blocks, semantic.instructions);
  return {
    prototypeId: proto.id,
    blocks,
    semanticInstructions: semantic.instructions,
    registerAnalysis,
    diagnostics: [...semantic.warnings, ...registerAnalysis.diagnostics]
  };
}

describe("register-aware IR", () => {
  it("models LOADNIL as defining only its A register", () => {
    const effects = getRegisterEffects(ins("LOADNIL", 0, { a: 2, b: 7 }));

    expect(effects.writes).toEqual([{ kind: "fixed", start: 2, end: 3 }]);
  });

  it("attaches reaching definitions, liveness, and REF-capture lifetime facts", () => {
    const child: Prototype = {
      id: 1,
      numUpvals: 1,
      instructions: [],
      constants: [],
      children: []
    };
    const proto: Prototype = {
      id: 0,
      maxStackSize: 4,
      numUpvals: 0,
      childIds: [1],
      children: [child],
      constants: [],
      instructions: [
        ins("LOADN", 0, { a: 1, d: 17 }),
        ins("NEWCLOSURE", 1, { a: 2, d: 0 }),
        ins("CAPTURE", 2, {
          a: 1,
          b: 1,
          isCaptureSlot: true,
          captureOwnerPC: 1
        }),
        ins("CLOSEUPVALS", 3, { a: 1 }),
        ins("RETURN", 4, { a: 0, b: 1, controlFlow: "return" })
      ]
    };
    const analysis = makeAnalysis(proto);
    const ir = liftPrototypeToIR(proto, analysis);
    const closure = ir.statements.find(
      (statement) => statement.kind === "assign" &&
        statement.pc === 1
    );

    expect(closure?.kind).toBe("assign");
    if (closure?.kind !== "assign" || closure.value.kind !== "closure") {
      throw new Error("Expected lifted closure assignment");
    }
    expect(closure.registerFacts).toMatchObject({
      uses: [1],
      definitions: [2],
      openRefsBefore: [],
      openRefsAfter: [1],
      reachingDefinitionsBefore: { "1": [0] }
    });
    expect(closure.value.captures).toEqual([{
      capturePC: 2,
      kind: "reference",
      sourceRegister: 1,
      reachingDefinitions: [0],
      referenceOpenAfterCapture: true
    }]);
    expect(ir.statements.some((statement) => statement.pc === 2)).toBe(false);
    expect(ir.registerAnalysis?.possiblyOpenRefsOut).toBeDefined();
    expect(ir.registerAnalysis?.safeReuseAfterPC[3]).toContain(1);
  });


  it("uses the ordered reaching definition when a closure destination is also captured", () => {
    const child: Prototype = {
      id: 3,
      numUpvals: 1,
      instructions: [],
      constants: [],
      children: []
    };
    const proto: Prototype = {
      id: 2,
      maxStackSize: 3,
      numUpvals: 0,
      childIds: [3],
      children: [child],
      constants: [],
      instructions: [
        ins("LOADN", 0, { a: 1, d: 9 }),
        ins("NEWCLOSURE", 1, { a: 1, d: 0 }),
        ins("CAPTURE", 2, {
          a: 1,
          b: 1,
          isCaptureSlot: true,
          captureOwnerPC: 1
        }),
        ins("CLOSEUPVALS", 3, { a: 1 }),
        ins("RETURN", 4, { a: 0, b: 1, controlFlow: "return" })
      ]
    };
    const ir = liftPrototypeToIR(proto, makeAnalysis(proto));
    const closure = ir.statements.find(
      (statement) => statement.kind === "assign" && statement.pc === 1
    );
    if (closure?.kind !== "assign" || closure.value.kind !== "closure") {
      throw new Error("Expected lifted closure assignment");
    }

    expect(closure.registerFacts?.reachingDefinitionsBefore[1]).toEqual([0]);
    expect(closure.value.captures?.[0].reachingDefinitions).toEqual([1]);
  });

  it("retains FASTCALL pairing and keeps the fallback CALL as a normal call", () => {
    const proto: Prototype = {
      id: 2,
      maxStackSize: 8,
      instructions: [
        ins("FASTCALL1", 0, {
          b: 5,
          controlFlow: "fastcall",
          target: 4,
          fastcallCallPC: 3,
          fastcallContinuationPC: 4
        }),
        ins("MOVE", 1, { a: 6, b: 7 }),
        ins("NOP", 2),
        ins("CALL", 3, { a: 0, b: 2, c: 2 }),
        ins("RETURN", 4, { a: 0, b: 1, controlFlow: "return" })
      ],
      constants: [],
      children: []
    };
    const semantic = buildSemanticInstructions(proto, [proto]);
    const analysis: PrototypeAnalysis = {
      prototypeId: proto.id,
      blocks: buildCFG(proto.instructions),
      semanticInstructions: semantic.instructions,
      diagnostics: semantic.warnings
    };
    const ir = liftPrototypeToIR(proto, analysis);

    expect(ir.statements.find((statement) => statement.kind === "fastcall")).toMatchObject({
      kind: "fastcall",
      pc: 0,
      pairedCallPC: 3,
      continuationPC: 4,
      fallbackStart: 1,
      fallbackEnd: 4
    });
    expect(ir.statements.find((statement) => statement.kind === "call")).toMatchObject({
      kind: "call",
      pc: 3
    });
  });

  it("marks referenceOpenAfterCapture as unknown when register facts are unavailable", () => {
    const child: Prototype = {
      id: 5,
      numUpvals: 1,
      instructions: [],
      constants: [],
      children: []
    };
    const proto: Prototype = {
      id: 4,
      maxStackSize: 3,
      numUpvals: 0,
      childIds: [5],
      children: [child],
      constants: [],
      instructions: [
        ins("LOADN", 0, { a: 1, d: 42 }),
        ins("NEWCLOSURE", 1, { a: 2, d: 0 }),
        ins("CAPTURE", 2, {
          a: 1,
          b: 1,
          isCaptureSlot: true,
          captureOwnerPC: 1
        }),
        ins("RETURN", 3, { a: 0, b: 1, controlFlow: "return" })
      ]
    };
    const semantic = buildSemanticInstructions(proto, [proto, child]);
    const analysis: PrototypeAnalysis = {
      prototypeId: proto.id,
      blocks: buildCFG(proto.instructions),
      semanticInstructions: semantic.instructions,
      diagnostics: semantic.warnings
    };
    const ir = liftPrototypeToIR(proto, analysis);
    const closure = ir.statements.find(
      (statement) => statement.kind === "assign" && statement.pc === 1
    );

    if (closure?.kind !== "assign" || closure.value.kind !== "closure") {
      throw new Error("Expected lifted closure assignment");
    }
    expect(closure.value.captures?.[0].referenceOpenAfterCapture).toBe("unknown");
  });
});
