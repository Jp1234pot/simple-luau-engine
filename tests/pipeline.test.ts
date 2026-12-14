import { describe, expect, it } from "vitest";
import { analyzeInput } from "../src/core/pipeline";

describe("analyzeInput pipeline", () => {
  it("analyzes Luau v4 bytecode into disassembly and pseudocode", () => {
    const luacV4 = new Uint8Array([
      0x04, 0x01, 0x01, 0x04, 0x6d, 0x61, 0x69, 0x6e, 0x01,
      0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02,
      0x04, 0x00, 0x2a, 0x00,
      0x16, 0x00, 0x02, 0x00,
      0x00, 0x00, 0x01, 0x01, 0x00, 0x00, 0x00
    ]);

    const res = analyzeInput(luacV4);
    expect(res.format).toBe("luau-v4");
    expect(res.version).toBe(4);
    expect(res.prototypes).toHaveLength(1);
    expect(res.disassembly).toContain("LOADN");
    expect(res.pseudocode).toContain("local v0 = 42");
    expect(res.pseudocode).toContain("return v0");
    expect(res.confidence).toBeGreaterThan(0.8);
    expect(res.prototypeAnalyses).toHaveLength(1);
    expect(res.prototypeAnalyses?.[0].prototypeId).toBe(res.prototypes[0].id);
    expect(res.prototypeAnalyses?.[0].semanticInstructions?.length).toBeGreaterThan(0);
    expect(res.prototypeAnalyses?.[0].registerAnalysis?.instructionFacts.length).toBeGreaterThan(0);
  });

  it("rejects a truncated bytecode stream missing its main prototype index", () => {
    const luacV4WithoutMainProto = new Uint8Array([
      0x04, 0x01, 0x01, 0x04, 0x6d, 0x61, 0x69, 0x6e, 0x01,
      0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02,
      0x04, 0x00, 0x2a, 0x00,
      0x16, 0x00, 0x02, 0x00,
      0x00, 0x00, 0x01, 0x01, 0x00, 0x00
    ]);

    const result = analyzeInput(luacV4WithoutMainProto);

    expect(result.prototypes).toHaveLength(0);
    expect(result.warnings.some((warning) =>
      warning.severity === "error" &&
      /missing main prototype index/.test(warning.message)
    )).toBe(true);
  });

  it.each([
    [12, "isVararg"],
    [28, "lineInfoEnabled"],
    [29, "debugInfoEnabled"]
  ] as const)("rejects noncanonical %s boolean metadata (%s)", (offset, field) => {
    const bytes = new Uint8Array([
      0x04, 0x01, 0x01, 0x04, 0x6d, 0x61, 0x69, 0x6e, 0x01,
      0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02,
      0x04, 0x00, 0x2a, 0x00,
      0x16, 0x00, 0x02, 0x00,
      0x00, 0x00, 0x01, 0x01, 0x00, 0x00, 0x00
    ]);
    bytes[offset] = 2;

    const result = analyzeInput(bytes);

    expect(result.prototypes).toHaveLength(0);
    expect(result.warnings.some((warning) =>
      warning.severity === "error" && warning.message.includes(field)
    )).toBe(true);
  });

  it("reports unsupported Lua 5.x bytecode without guessing", () => {
    const lua51 = new Uint8Array([0x1b, 0x4c, 0x75, 0x61, 0x51, 0x00]);
    const res = analyzeInput(lua51);
    expect(res.format).toBe("standard-lua-5x");
    expect(res.prototypes).toHaveLength(0);
    expect(res.warnings.some((w) => w.severity === "error")).toBe(true);
  });
});
