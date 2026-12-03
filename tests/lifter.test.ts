import { describe, expect, it } from "vitest";
import type { Constant, Instruction, Prototype } from "../src/core/types";
import { liftPrototypeToIR } from "../src/decompiler/lifter";

function makeInstruction(
  name: string,
  fields: Partial<Instruction> = {}
): Instruction {
  return {
    pc: 0,
    word: 0,
    opcode: 0,
    name,
    encoding: "ABC",
    aux: [],
    size: 1,
    ...fields
  };
}

function makePrototype(
  fields: Partial<Prototype> = {}
): Prototype {
  return {
    id: 0,
    instructions: [],
    constants: [],
    children: [],
    ...fields
  };
}

describe("liftPrototypeToIR", () => {
  it("resolves NEWCLOSURE through the child prototype list", () => {
    const child = makePrototype({ id: 7 });
    const proto = makePrototype({
      children: [child],
      instructions: [
        makeInstruction("NEWCLOSURE", { a: 2, d: 0 })
      ]
    });

    const result = liftPrototypeToIR(proto);

    expect(result.statements[0]).toEqual({
      kind: "assign",
      pc: 0,
      target: "v2",
      value: { kind: "closure", protoId: 7 }
    });
  });

  it("resolves DUPCLOSURE through its closure constant", () => {
    const closureConstant: Constant = {
      index: 0,
      kind: "closure",
      value: "proto_9",
      raw: 9
    };

    const proto = makePrototype({
      constants: [closureConstant],
      instructions: [
        makeInstruction("DUPCLOSURE", { a: 3, d: 0 })
      ]
    });

    const result = liftPrototypeToIR(proto);

    expect(result.statements[0]).toEqual({
      kind: "assign",
      pc: 0,
      target: "v3",
      value: { kind: "closure", protoId: 9 }
    });
  });

  it("reports a missing NEWCLOSURE child", () => {
    const proto = makePrototype({
      instructions: [
        makeInstruction("NEWCLOSURE", { a: 1, d: 4 })
      ]
    });

    const result = liftPrototypeToIR(proto);

    expect(result.statements[0]).toMatchObject({
      kind: "comment",
      text: "NEWCLOSURE references missing child prototype 4"
    });
  });

  it("reports an invalid DUPCLOSURE constant", () => {
    const proto = makePrototype({
      constants: [
        {
          index: 0,
          kind: "string",
          value: "not a closure"
        }
      ],
      instructions: [
        makeInstruction("DUPCLOSURE", { a: 1, d: 0 })
      ]
    });

    const result = liftPrototypeToIR(proto);

    expect(result.statements[0]).toMatchObject({
      kind: "comment",
      text: "DUPCLOSURE references invalid closure constant K(0)"
    });
  });

  it("does not carry NAMECALL metadata across another instruction", () => {
    const proto = makePrototype({
      constants: [
        { index: 0, kind: "string", value: "run" }
      ],
      instructions: [
        makeInstruction("NAMECALL", { pc: 0, a: 1, aux: [0] }),
        makeInstruction("MOVE", { pc: 1, a: 2, b: 3 }),
        makeInstruction("CALL", { pc: 2, a: 1, b: 2, c: 2 })
      ]
    });

    const result = liftPrototypeToIR(proto);
    const call = result.statements.find(
      (statement) => statement.kind === "call"
    );

    expect(call).toMatchObject({
      kind: "call",
      isMethod: false
    });
  });

  it("preserves NAMECALL metadata for a directly following CALL", () => {
    const proto = makePrototype({
      constants: [
        { index: 0, kind: "string", value: "run" }
      ],
      instructions: [
        makeInstruction("NAMECALL", { pc: 0, a: 1, aux: [0] }),
        makeInstruction("CALL", { pc: 1, a: 1, b: 2, c: 2 })
      ]
    });

    const result = liftPrototypeToIR(proto);
    const call = result.statements.find(
      (statement) => statement.kind === "call"
    );

    expect(call).toMatchObject({
      kind: "call",
      isMethod: true,
      methodName: "run"
    });
  });
});
