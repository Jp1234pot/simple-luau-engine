import { describe, expect, it } from "vitest";
import type { Instruction, Prototype } from "../src/core/types";
import { emitPseudocode } from "../src/decompiler/pseudocode";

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
  instructions: Instruction[]
): Prototype {
  return {
    id: 0,
    instructions,
    constants: [],
    children: []
  };
}

describe("emitPseudocode register ranges", () => {
  it("preserves dynamic CALL arguments", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("CALL", { a: 0, b: 0, c: 2 })
      ])
    ]);

    expect(output).toContain(
      "CALL v0, args=v1..top, results=v0"
    );
    expect(output).not.toContain("...");
  });

  it("preserves dynamic CALL results", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("CALL", { a: 0, b: 2, c: 0 })
      ])
    ]);

    expect(output).toContain(
      "CALL v0, args=v1, results=v0..top"
    );
  });

  it("preserves both dynamic CALL ranges", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("CALL", { a: 2, b: 0, c: 0 })
      ])
    ]);

    expect(output).toContain(
      "CALL v2, args=v3..top, results=v2..top"
    );
  });

  it("renders fixed CALL arguments and results", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("CALL", { a: 0, b: 3, c: 3 })
      ])
    ]);

    expect(output).toContain(
      "local v0, v1 = v0(v1, v2)"
    );
  });

  it("renders zero-result CALL correctly", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("CALL", { a: 0, b: 1, c: 1 })
      ])
    ]);

    expect(output).toContain("v0()");
  });

  it("preserves dynamic RETURN ranges", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("RETURN", { a: 2, b: 0 })
      ])
    ]);

    expect(output).toContain("RETURN v2..top");
  });

  it("renders zero-value RETURN correctly", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("RETURN", { a: 0, b: 1 })
      ])
    ]);

    expect(output).toContain("return");
    expect(output).not.toContain("return v0");
  });

  it("preserves dynamic GETVARARGS ranges", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("GETVARARGS", { a: 3, b: 0 })
      ])
    ]);

    expect(output).toContain("GETVARARGS v3..top");
  });

  it("renders fixed GETVARARGS ranges", () => {
    const output = emitPseudocode([
      makePrototype([
        makeInstruction("GETVARARGS", { a: 3, b: 3 })
      ])
    ]);

    expect(output).toContain("GETVARARGS v3..v4");
  });

  it("renders method calls without exposing the implicit receiver", () => {
    const output = emitPseudocode([
      {
        ...makePrototype([
          makeInstruction("NAMECALL", {
            pc: 0,
            a: 0,
            aux: [0]
          }),
          makeInstruction("CALL", {
            pc: 1,
            a: 0,
            b: 3,
            c: 2
          })
        ]),
        constants: [
          {
            index: 0,
            kind: "string",
            value: "Destroy"
          }
        ]
      }
    ]);

    expect(output).toContain("v1:Destroy(v2)");
    expect(output).not.toContain("v1:Destroy(v1, v2)");
  });
});
