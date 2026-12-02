import { describe, expect, it } from "vitest";
import { BinaryReader } from "../src/core/binary-reader";

describe("BinaryReader", () => {
  it("reads unsigned bytes, u32, i32, and varints", () => {
    const reader = new BinaryReader(new Uint8Array([0x05, 0x80, 0x01, 0x2a, 0x00, 0x00, 0x00]));
    expect(reader.readU8()).toBe(5);
    expect(reader.readVarInt()).toBe(128);
    expect(reader.readU32()).toBe(42);
    expect(reader.isEOF).toBe(true);
  });

  it("enforces bounds and maxBytes", () => {
    expect(() => new BinaryReader(new Uint8Array(10), 4)).toThrow();
    const reader = new BinaryReader(new Uint8Array([1, 2]));
    expect(() => reader.readU32()).toThrow(/Unexpected end of input/);
  });
});
