import { describe, expect, it } from "vitest";
import { decodeWords, OpcodeRegistry } from "../src/backends/standard/decoder";
import { getOpcodeRegistryForVersion } from "../src/core/registry";

describe("decodeWords", () => {
  it("decodes sample ABC instructions", () => {
    const registry = new OpcodeRegistry([
      { code: 1, name: "LOADNIL", encoding: "ABC" },
      { code: 2, name: "MOVE", encoding: "ABC" },
      { code: 3, name: "RETURN", encoding: "ABC", controlFlow: "return" }
    ]);

    const decoded = decodeWords([257, 131330, 3], registry);
    expect(decoded.map((d) => d.name)).toEqual(["LOADNIL", "MOVE", "RETURN"]);
    expect(decoded[0].a).toBe(1);
    expect(decoded[1].a).toBe(1);
    expect(decoded[1].b).toBe(2);
  });

  it("handles version-specific opcodes and AUX jump targets", () => {
    const v3 = getOpcodeRegistryForVersion(3);
    const v5 = getOpcodeRegistryForVersion(5);
    expect(v3.get(81)).toBeUndefined(); // IDIV added in v4
    expect(v5.get(81)?.name).toBe("IDIV");
    expect(v5.get(71)?.name).toBe("SUBRK");
  });

  it("calculates D-format jump targets independently of AUX size", () => {
    const registry = new OpcodeRegistry([
      { code: 1, name: "JUMP", encoding: "AD", controlFlow: "jump" },
      { code: 2, name: "JUMPIFEQ", encoding: "AD", auxWords: 1, controlFlow: "conditional" }
    ]);

    const decoded = decodeWords([
      0x00010001, // JUMP: PC 0, D = 1
      0x00010002, // JUMPIFEQ: PC 1, D = 1
      0,           // AUX word
      0            // Next instruction
    ], registry);

    expect(decoded[0].target).toBe(2);
    expect(decoded[1].target).toBe(3);
  });

  it("calculates E-format jump targets", () => {
    const registry = new OpcodeRegistry([
      { code: 1, name: "JUMPX", encoding: "E", controlFlow: "jump" }
    ]);

    const decoded = decodeWords([0x00000101, 0], registry);

    expect(decoded[0].target).toBe(2);
  });
});

describe("jump target regression", () => {
  it("calculates D-format targets independently of AUX size", () => {
    const registry = new OpcodeRegistry([
      { code: 1, name: "JUMP", encoding: "AD", controlFlow: "jump" },
      { code: 2, name: "JUMPIFEQ", encoding: "AD", auxWords: 1, controlFlow: "conditional" }
    ]);

    const decoded = decodeWords([
      0x00010001,
      0x00010002,
      0,
      0
    ], registry);

    expect(decoded[0].target).toBe(2);
    expect(decoded[1].target).toBe(3);
  });

  it("calculates E-format targets", () => {
    const registry = new OpcodeRegistry([
      { code: 1, name: "JUMPX", encoding: "E", controlFlow: "jump" }
    ]);

    const decoded = decodeWords([0x00000101, 0], registry);

    expect(decoded[0].target).toBe(2);
  });
});

describe("LOADB skip target regression", () => {
  it("calculates the skip target from C", () => {
    const registry = new OpcodeRegistry([
      { code: 0, name: "NOP", encoding: "ABC", controlFlow: "next" },
      { code: 3, name: "LOADB", encoding: "ABC", controlFlow: "skip" }

    ]);
    const decoded = decodeWords([
      0x02000003,
      0,
      0,
      0
    ], registry);

    expect(decoded[0].c).toBe(2);
    expect(decoded[0].target).toBe(3);
  });

  it("does not assign a skip target when C is zero", () => {
    const registry = new OpcodeRegistry([
      { code: 3, name: "LOADB", encoding: "ABC", controlFlow: "skip" }
    ]);

    const decoded = decodeWords([0x00000003], registry);

    expect(decoded[0].target).toBeUndefined();
  });
});

describe("FASTCALL target regression", () => {
  it.each([
    ["FASTCALL", 68, 0],
    ["FASTCALL1", 73, 0],
    ["FASTCALL2", 74, 1],
    ["FASTCALL2K", 75, 1],
    ["FASTCALL3", 60, 1]
  ])("calculates the target for %s", (name, code, auxWords) => {
    const registry = new OpcodeRegistry([
      {
        code: Number(code),
        name: String(name),
        encoding: "ABC",
        auxWords: Number(auxWords),
        controlFlow: "fastcall"
      }
    ]);

    const word = (2 << 24) | Number(code);
    const words = [word, ...(Number(auxWords) ? [0] : []), 0, 0, 0, 0];

    const decoded = decodeWords(words, registry);

    expect(decoded[0].target).toBe(4);
  });
});

describe("bytecode version transition regression", () => {
  it("enables IDIV starting at version 4", () => {
    expect(getOpcodeRegistryForVersion(3).get(81)).toBeUndefined();
    expect(getOpcodeRegistryForVersion(4).get(81)?.name).toBe("IDIV");
  });

  it("enables SUBRK starting at version 5", () => {
    expect(getOpcodeRegistryForVersion(4).get(71)).toBeUndefined();
    expect(getOpcodeRegistryForVersion(5).get(71)?.name).toBe("SUBRK");
  });

  it("enables FASTCALL3 starting at version 6", () => {
    expect(getOpcodeRegistryForVersion(5).get(60)).toBeUndefined();
    expect(getOpcodeRegistryForVersion(6).get(60)?.name).toBe("FASTCALL3");
  });
});
