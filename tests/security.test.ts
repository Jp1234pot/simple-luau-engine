import { describe, expect, it } from "vitest";
import { BinaryReader } from "../src/core/binary-reader";
import {
  decodeWords,
  OpcodeRegistry,
  validateJumpTargets
} from "../src/backends/standard/decoder";
import { parseLuauBytecode } from "../src/backends/standard/parser";
import { analyzeInput } from "../src/core/pipeline";
import type { OpcodeSpec } from "../src/core/types";

function encodeVarInt(value: number): number[] {
  const bytes: number[] = [];
  let v = value;
  do {
    let b = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    bytes.push(b);
  } while (v > 0);
  return bytes;
}

describe("SEC-001 Security Regression Suite", () => {
  it("1. rejects empty input", () => {
    const res = analyzeInput(new Uint8Array(0));
    expect(res.format).toBe("empty-input");
    expect(res.warnings.some((w) => w.severity === "error")).toBe(true);
  });

  it("2. rejects truncated binary headers", () => {
    const res = analyzeInput(new Uint8Array([0x04]));
    expect(res.prototypes).toHaveLength(0);
    expect(res.warnings.some((w) => w.severity === "error")).toBe(true);
  });

  it("3. rejects truncated U32 values and preserves reader position", () => {
    const reader = new BinaryReader(new Uint8Array([0x01, 0x02, 0x03]));
    expect(() => reader.readU32()).toThrow(/Unexpected end of input/);
    expect(reader.position).toBe(0);
  });

  it("4. rejects unterminated varints and restores position", () => {
    const reader = new BinaryReader(new Uint8Array([0x80, 0x80]));
    expect(() => reader.readVarInt()).toThrow(/Unexpected end of input/);
    expect(reader.position).toBe(0);
  });

  it("5. rejects overlong varints", () => {
    const overlong = new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]);
    const reader = new BinaryReader(overlong);
    expect(() => reader.readVarInt()).toThrow(/maximum encoded length/);
    expect(reader.position).toBe(0);
  });

  it("6. rejects varint integer overflow (> MAX_SAFE_INTEGER)", () => {
    const overflow = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]);
    const reader = new BinaryReader(overflow);
    expect(() => reader.readVarInt()).toThrow(/integer overflow/);
    expect(reader.position).toBe(0);
  });

  it("7. rejects negative AUX counts", () => {
    expect(
      () =>
        new OpcodeRegistry([
          { code: 1, name: "BAD_NEG", encoding: "ABC", auxWords: -1 }
        ])
    ).toThrow(/Invalid auxWords/);
  });

  it("8. rejects fractional AUX counts", () => {
    expect(
      () =>
        new OpcodeRegistry([
          { code: 1, name: "BAD_FRAC", encoding: "ABC", auxWords: 1.5 }
        ])
    ).toThrow(/Invalid auxWords/);
  });

  it("9. rejects truncated AUX instructions", () => {
    const reg = new OpcodeRegistry([
      { code: 7, name: "GETGLOBAL", encoding: "ABC", auxWords: 1 }
    ]);
    expect(() => decodeWords([7], reg)).toThrow(/Truncated AUX data/);
  });

  it("10. rejects invalid opcode encodings", () => {
    expect(
      () =>
        new OpcodeRegistry([
          { code: 1, name: "BAD_ENC", encoding: "XYZ" as OpcodeSpec["encoding"] }
        ])
    ).toThrow(/Invalid encoding/);
  });

  it("11. rejects duplicate opcode codes", () => {
    expect(
      () =>
        new OpcodeRegistry([
          { code: 1, name: "OP_A", encoding: "ABC" },
          { code: 1, name: "OP_B", encoding: "AD" }
        ])
    ).toThrow(/Duplicate opcode/);
  });

  it("12. rejects invalid opcode names", () => {
    expect(
      () =>
        new OpcodeRegistry([
          { code: 1, name: "   ", encoding: "ABC" }
        ])
    ).toThrow(/Invalid opcode name/);
  });

  it("13. rejects invalid control-flow metadata", () => {
    expect(
      () =>
        new OpcodeRegistry([
          {
            code: 1,
            name: "BAD_CF",
            encoding: "ABC",
            controlFlow: "teleport" as OpcodeSpec["controlFlow"]
          }
        ])
    ).toThrow(/Invalid controlFlow/);
  });

  it("14. rejects invalid instruction words (non-integer, negative, > uint32)", () => {
    const reg = new OpcodeRegistry([{ code: 1, name: "NOP", encoding: "ABC" }]);
    expect(() => decodeWords([-1], reg)).toThrow(/Invalid instruction word/);
    expect(() => decodeWords([1.25], reg)).toThrow(/Invalid instruction word/);
    expect(() => decodeWords([0x1_0000_0000], reg)).toThrow(/Invalid instruction word/);
  });

  it("15. rejects excessive string counts", () => {
    const payload = new Uint8Array([0x04, 0x01, ...encodeVarInt(100_000)]);
    expect(() => parseLuauBytecode(payload, { maxStringCount: 100 })).toThrow(
      /String table count/
    );
  });

  it("16. rejects excessive prototype counts", () => {
    const payload = new Uint8Array([
      0x04, 0x01, 0x00,
      ...encodeVarInt(50_000)
    ]);
    expect(() => parseLuauBytecode(payload, { maxProtoCount: 100 })).toThrow(
      /Prototype count/
    );
  });

  it("17. rejects excessive instruction counts", () => {
    const payload = new Uint8Array([
      0x04, 0x01, 0x00, 0x01,
      0x02, 0x00, 0x00, 0x00,
      0x00, 0x00,
      ...encodeVarInt(500)
    ]);
    expect(() =>
      parseLuauBytecode(payload, { maxInstructionsPerProto: 50 })
    ).toThrow(/Instruction count/);
  });

  it("18. rejects invalid constant references (out-of-bounds string ID)", () => {
    const payload = new Uint8Array([
      0x04, 0x01, 0x00, 0x01,
      0x02, 0x00, 0x00, 0x00,
      0x00, 0x00,
      0x00,
      0x01,
      0x03, 0x05
    ]);
    expect(() => parseLuauBytecode(payload)).toThrow(/Invalid string table index/);
  });

  it("19. rejects invalid child prototype references", () => {
    const payload = new Uint8Array([
      0x04, 0x01, 0x00, 0x01,
      0x02, 0x00, 0x00, 0x00,
      0x00, 0x00,
      0x00,
      0x00,
      0x01,
      0x09
    ]);
    expect(() => parseLuauBytecode(payload)).toThrow(/Invalid child prototype ID/);
  });

  it("20. detects and reports invalid jump targets without mutating target", () => {
    const reg = new OpcodeRegistry([
      { code: 23, name: "JUMP", encoding: "AD", controlFlow: "jump" }
    ]);
    const word = 23 | (50 << 16);
    const decoded = decodeWords([word], reg);
    expect(decoded[0].target).toBe(51);
    const warnings = validateJumpTargets(decoded, 1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("Out-of-bounds jump target PC 51");
  });

  it("21. rejects oversized JSON input", () => {
    const bigJson = JSON.stringify({
      words: new Array(1000).fill(0)
    });
    const res = analyzeInput(bigJson, { maxJsonBytes: 128 });
    expect(res.format).toBe("oversized-json");
    expect(res.warnings.some((w) => w.severity === "error")).toBe(true);
  });

  it("22. rejects malformed JSON safely", () => {
    const res = analyzeInput("{ not valid json");
    expect(res.format).toBe("malformed-json");
    expect(res.warnings.some((w) => w.severity === "error")).toBe(true);
  });

  it("23. terminates cleanly on random malformed byte sequences", () => {
    const start = performance.now();
    for (let i = 0; i < 50; i++) {
      const buf = new Uint8Array(256);
      for (let j = 0; j < buf.length; j++) {
        buf[j] = (i * 37 + j * 131) & 0xff;
      }
      const res = analyzeInput(buf);
      expect(typeof res.format).toBe("string");
    }
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(1000);
  });
});
