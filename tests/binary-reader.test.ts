import { describe, expect, it } from "vitest";
import {
  BinaryReader,
  BinaryReaderError,
} from "../src/core/binary-reader";

function expectReaderError(
  action: () => unknown,
  code: BinaryReaderError["code"]
): BinaryReaderError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(BinaryReaderError);
    const readerError = error as BinaryReaderError;
    expect(readerError.code).toBe(code);
    return readerError;
  }

  throw new Error(\`Expected BinaryReaderError with code \${code}\`);
}

describe("BinaryReader construction", () => {
  it("accepts ordinary and zero-length Uint8Array views", () => {
    const reader = new BinaryReader(new Uint8Array([1, 2, 3]));
    expect(reader.length).toBe(3);
    expect(reader.readU8()).toBe(1);

    const empty = new BinaryReader(new Uint8Array(0));
    expect(empty.length).toBe(0);
    expect(empty.isEOF).toBe(true);
    expect(empty.remaining).toBe(0);
  });

  it("rejects non-Uint8Array views and invalid inputs", () => {
    expectReaderError(
      () => new BinaryReader(new Uint16Array([1]) as unknown as Uint8Array),
      "INVALID_INPUT"
    );
    expectReaderError(
      () => new BinaryReader(new DataView(new ArrayBuffer(4)) as unknown as Uint8Array),
      "INVALID_INPUT"
    );
    expectReaderError(
      () => new BinaryReader(null as unknown as Uint8Array),
      "INVALID_INPUT"
    );
  });

  it("rejects SharedArrayBuffer-backed views when supported", () => {
    if (typeof SharedArrayBuffer === "undefined") return;

    const bytes = new Uint8Array(new SharedArrayBuffer(4));
    expectReaderError(
      () => new BinaryReader(bytes),
      "INVALID_INPUT"
    );
  });

  it("rejects detached ArrayBuffers when transfer is supported", () => {
    if (typeof structuredClone !== "function") return;

    const buffer = new ArrayBuffer(4);
    const bytes = new Uint8Array(buffer);
    structuredClone(buffer, { transfer: [buffer] });

    expectReaderError(
      () => new BinaryReader(bytes),
      "INVALID_INPUT"
    );
  });

  it("rejects invalid limits and preserves hostile getter failures", () => {
    expectReaderError(
      () => new BinaryReader(new Uint8Array(1), 0),
      "INVALID_CONFIGURATION"
    );
    expectReaderError(
      () => new BinaryReader(new Uint8Array(1), {
        maxVarIntBytes: 9,
      }),
      "INVALID_CONFIGURATION"
    );
    expectReaderError(
      () => new BinaryReader(new Uint8Array(1), {
        maxStringLength: 8,
        maxReadLength: 4,
      }),
      "INVALID_CONFIGURATION"
    );

    const hostile = Object.defineProperty({}, "maxBytes", {
      get() {
        throw new Error("configuration getter failed");
      },
    });

    const error = expectReaderError(
      () => new BinaryReader(
        new Uint8Array(1),
        hostile as never
      ),
      "INVALID_CONFIGURATION"
    );
    expect(error.cause).toBeInstanceOf(Error);
  });

  it("rejects a revoked Proxy used as limits", () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();

    expectReaderError(
      () => new BinaryReader(
        new Uint8Array(1),
        revoked.proxy as never
      ),
      "INVALID_CONFIGURATION"
    );
  });

  it("revalidates the original buffer after configuration getters run", () => {
    if (typeof structuredClone !== "function") return;

    const buffer = new ArrayBuffer(4);
    const bytes = new Uint8Array(buffer);
    const limits = Object.defineProperty({}, "maxBytes", {
      get() {
        structuredClone(buffer, { transfer: [buffer] });
        return 4;
      },
    });

    expectReaderError(
      () => new BinaryReader(bytes, limits as never),
      "INVALID_INPUT"
    );
  });
});

describe("BinaryReader fixed-width reads", () => {
  it("reads unsigned, signed, and floating-point values little-endian", () => {
    const bytes = new Uint8Array([
      0x05,
      0x2a, 0x00, 0x00, 0x00,
      0xfe, 0xff, 0xff, 0xff,
      0x00, 0x00, 0x80, 0x3f,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xf0, 0x3f,
    ]);
    const reader = new BinaryReader(bytes);

    expect(reader.readU8()).toBe(5);
    expect(reader.readU32()).toBe(42);
    expect(reader.readI32()).toBe(-2);
    expect(reader.readF32()).toBe(1);
    expect(reader.readF64()).toBe(1);
    expect(reader.isEOF).toBe(true);
  });

  it("reports EOF with the requested length and preserves the cursor", () => {
    const reader = new BinaryReader(new Uint8Array([1, 2]));
    const error = expectReaderError(
      () => reader.readU32(),
      "UNEXPECTED_EOF"
    );

    expect(error.offset).toBe(0);
    expect(error.requestedLength).toBe(4);
    expect(reader.position).toBe(0);
    expect(reader.remaining).toBe(2);
  });

  it("validates seek positions without changing the cursor on failure", () => {
    const reader = new BinaryReader(new Uint8Array([1, 2]));
    reader.seek(1);

    expectReaderError(() => reader.seek(3), "INVALID_INPUT");
    expect(reader.position).toBe(1);
    expectReaderError(() => reader.seek(-1), "INVALID_INPUT");
    expect(reader.position).toBe(1);
  });
});

describe("BinaryReader byte and string reads", () => {
  it("returns an independent copy from readBytes", () => {
    const source = new Uint8Array([10, 20, 30]);
    const reader = new BinaryReader(source);
    const result = reader.readBytes(2);

    result[0] = 99;
    expect(source[0]).toBe(10);
    expect(reader.position).toBe(2);
  });

  it("supports zero-length reads", () => {
    const reader = new BinaryReader(new Uint8Array([1]));
    expect(reader.readBytes(0)).toEqual(new Uint8Array(0));
    expect(reader.readUtf8String(0)).toBe("");
    expect(reader.position).toBe(0);
  });

  it("enforces read and string limits", () => {
    const reader = new BinaryReader(
      new Uint8Array([1, 2, 3, 4]),
      {
        maxBytes: 4,
        maxReadLength: 2,
        maxStringLength: 2,
      }
    );

    const bytesError = expectReaderError(
      () => reader.readBytes(3),
      "RESOURCE_LIMIT"
    );
    expect(bytesError.requestedLength).toBe(3);
    expect(reader.position).toBe(0);

    const stringError = expectReaderError(
      () => reader.readUtf8String(3),
      "RESOURCE_LIMIT"
    );
    expect(stringError.requestedLength).toBe(3);
    expect(reader.position).toBe(0);
  });

  it("decodes valid UTF-8 and preserves a leading BOM", () => {
    const bytes = new TextEncoder().encode("\uFEFFhello");
    const reader = new BinaryReader(bytes);

    expect(reader.readUtf8String(bytes.length)).toBe("\uFEFFhello");
    expect(reader.isEOF).toBe(true);
  });

  it("rejects malformed UTF-8 and preserves the cursor", () => {
    const reader = new BinaryReader(new Uint8Array([0xc3, 0x28]));
    const error = expectReaderError(
      () => reader.readUtf8String(2),
      "INVALID_INPUT"
    );

    expect(error.requestedLength).toBe(2);
    expect(error.cause).toBeInstanceOf(Error);
    expect(reader.position).toBe(0);
  });

  it("rejects reads beyond EOF without advancing", () => {
    const reader = new BinaryReader(new Uint8Array([0x61]));
    expectReaderError(
      () => reader.readUtf8String(2),
      "UNEXPECTED_EOF"
    );
    expect(reader.position).toBe(0);
  });
});

describe("BinaryReader unsigned varints", () => {
  it("reads zero, one-byte, and multi-byte values", () => {
    const reader = new BinaryReader(
      new Uint8Array([0x00, 0x7f, 0x80, 0x01, 0xac, 0x02])
    );

    expect(reader.readVarInt()).toBe(0);
    expect(reader.readVarInt()).toBe(127);
    expect(reader.readVarInt()).toBe(128);
    expect(reader.readVarInt()).toBe(300);
    expect(reader.isEOF).toBe(true);
  });

  it("reads Number.MAX_SAFE_INTEGER", () => {
    const reader = new BinaryReader(
      new Uint8Array([
        0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0x0f,
      ])
    );

    expect(reader.readVarInt()).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("rejects integer overflow and restores the cursor", () => {
    const reader = new BinaryReader(
      new Uint8Array([
        0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0x10,
      ])
    );

    expectReaderError(
      () => reader.readVarInt(),
      "INTEGER_OVERFLOW"
    );
    expect(reader.position).toBe(0);
  });

  it("rejects non-canonical encodings and restores the cursor", () => {
    const reader = new BinaryReader(
      new Uint8Array([0x80, 0x00])
    );

    expectReaderError(
      () => reader.readVarInt(),
      "INVALID_INPUT"
    );
    expect(reader.position).toBe(0);
  });

  it("distinguishes configured length limits from the protocol limit", () => {
    const configured = new BinaryReader(
      new Uint8Array([0x80, 0x80]),
      { maxVarIntBytes: 1 }
    );
    expectReaderError(
      () => configured.readVarInt(),
      "RESOURCE_LIMIT"
    );
    expect(configured.position).toBe(0);

    const protocol = new BinaryReader(
      new Uint8Array([
        0x80, 0x80, 0x80, 0x80,
        0x80, 0x80, 0x80, 0x80,
      ])
    );
    const error = expectReaderError(
      () => protocol.readVarInt(),
      "INVALID_INPUT"
    );
    expect(error.requestedLength).toBeUndefined();
    expect(error.cause).toBeInstanceOf(BinaryReaderError);
    expect(
      (error.cause as BinaryReaderError).requestedLength
    ).toBe(1);
    expect(protocol.position).toBe(0);
  });

  it("preserves EOF as the cause of an unterminated varint", () => {
    const reader = new BinaryReader(
      new Uint8Array([0x80])
    );
    const error = expectReaderError(
      () => reader.readVarInt(),
      "UNEXPECTED_EOF"
    );

    expect(error.requestedLength).toBeUndefined();
    expect(error.cause).toBeInstanceOf(BinaryReaderError);
    expect(
      (error.cause as BinaryReaderError).requestedLength
    ).toBe(1);
    expect(reader.position).toBe(0);
  });
});

describe("BinaryReader backing-buffer bounds", () => {
  it("does not expand its fixed length when a resizable buffer grows", () => {
    try {
      const buffer = new ArrayBuffer(2, { maxByteLength: 8 });
      const reader = new BinaryReader(new Uint8Array(buffer));

      buffer.resize(8);

      expect(reader.length).toBe(2);
      expect(reader.remaining).toBe(2);
      expectReaderError(
        () => reader.readBytes(3),
        "UNEXPECTED_EOF"
      );
    } catch (error) {
      if (
        error instanceof BinaryReaderError
      ) {
        throw error;
      }
      // Resizable ArrayBuffer is not available in every supported runtime.
      if (
        error instanceof TypeError &&
        /maxByteLength|resize|resizable/i.test(error.message)
      ) {
        return;
      }
      throw error;
    }
  });

  it("invalidates a reader when its resizable buffer shrinks below its view", () => {
    try {
      const buffer = new ArrayBuffer(4, { maxByteLength: 8 });
      const reader = new BinaryReader(new Uint8Array(buffer));

      buffer.resize(2);

      expectReaderError(
        () => reader.readU8(),
        "INVALID_INPUT"
      );
    } catch (error) {
      if (error instanceof BinaryReaderError) {
        throw error;
      }
      if (
        error instanceof TypeError &&
        /maxByteLength|resize|resizable/i.test(error.message)
      ) {
        return;
      }
      throw error;
    }
  });
});
