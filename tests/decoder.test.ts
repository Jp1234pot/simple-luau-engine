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
