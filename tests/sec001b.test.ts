import { describe, expect, it } from "vitest";
import { BinaryReader } from "../src/core/binary-reader";
import { OpcodeRegistry } from "../src/backends/standard/decoder";
import {
  detectPrototypeCycle,
  parseLuauBytecode
} from "../src/backends/standard/parser";
import { analyzeInput } from "../src/core/pipeline";
import type { OpcodeSpec, Prototype } from "../src/core/types";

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

function makeProtoNode(id: number, childIds: number[]): Prototype {
  return {
    id,
    name: `proto_${id}`,
    instructions: [],
    constants: [],
    children: [],
    childIds
  };
}

function buildMultiProtoBudgetFixture(opts: {
  protoCount: number;
  constantsPerProto?: number;
  childrenPerProto?: number;
  locvarsPerProto?: number;
  upvalsPerProto?: number;
}): Uint8Array {
  const {
    protoCount,
    constantsPerProto = 0,
    childrenPerProto = 0,
    locvarsPerProto = 0,
    upvalsPerProto = 0
  } = opts;

  const bytes: number[] = [0x04, 0x01, 0x01, 0x01, 0x78]; // v4, types1, 1 string "x"
  bytes.push(...encodeVarInt(protoCount));

  for (let p = 0; p < protoCount; p++) {
    bytes.push(4, 0, 0, 0, 0, 0); // stack=4, params=0, upvals=0, vararg=0, flags=0, typeInfo=0
    bytes.push(0x00); // sizeCode = 0

    bytes.push(...encodeVarInt(constantsPerProto));
    for (let k = 0; k < constantsPerProto; k++) {
      bytes.push(0x00); // LBC_CONSTANT_NIL
    }

    bytes.push(...encodeVarInt(childrenPerProto));
    for (let c = 0; c < childrenPerProto; c++) {
      const target = p === 0 ? 1 : 0;
      bytes.push(...encodeVarInt(target));
    }

    bytes.push(0x01, 0x00, 0x00); // lineDefined=1, debugName=0, lineInfo=0

    if (locvarsPerProto > 0 || upvalsPerProto > 0) {
      bytes.push(0x01); // debugInfoEnabled = 1
      bytes.push(...encodeVarInt(locvarsPerProto));
      for (let l = 0; l < locvarsPerProto; l++) {
        bytes.push(0x01, 0x00, 0x00, 0x00); // name=1("x"), start=0, end=0, reg=0
      }
      bytes.push(...encodeVarInt(upvalsPerProto));
      for (let u = 0; u < upvalsPerProto; u++) {
        bytes.push(0x01); // name=1("x")
      }
    } else {
      bytes.push(0x00);
    }
  }

  bytes.push(0x00);
  return new Uint8Array(bytes);
}

describe("SEC-011: Iterative Prototype Cycle Detection", () => {
  it("rejects self-reference", () => {
    expect(() => detectPrototypeCycle([makeProtoNode(0, [0])])).toThrow(/cyclic/);
  });

  it("rejects two-node cycle", () => {
    expect(() =>
      detectPrototypeCycle([makeProtoNode(0, [1]), makeProtoNode(1, [0])])
    ).toThrow(/cyclic/);
  });

  it("rejects multi-node cycle", () => {
    expect(() =>
      detectPrototypeCycle([
        makeProtoNode(0, [1]),
        makeProtoNode(1, [2]),
        makeProtoNode(2, [3]),
        makeProtoNode(3, [1])
      ])
    ).toThrow(/cyclic/);
  });

  it("accepts valid 200-deep chain", () => {
    const protos = Array.from({ length: 200 }, (_, i) =>
      makeProtoNode(i, i < 199 ? [i + 1] : [])
    );
    expect(() => detectPrototypeCycle(protos)).not.toThrow();
  });

  it("accepts valid chain near configured prototype limit (9,500 deep)", () => {
    const n = 9500;
    const protos = Array.from({ length: n }, (_, i) =>
      makeProtoNode(i, i < n - 1 ? [i + 1] : [])
    );
    expect(() => detectPrototypeCycle(protos)).not.toThrow();
  });

  it("accepts large acyclic DAG", () => {
    const protos = Array.from({ length: 1000 }, (_, i) =>
      makeProtoNode(i, i + 2 < 1000 ? [i + 1, i + 2] : [])
    );
    expect(() => detectPrototypeCycle(protos)).not.toThrow();
  });
});

describe("SEC-012: Pre-Allocation Input Validation", () => {
  it("rejects oversized ASCII strings before UTF-8 allocation", () => {
    const bigAscii = "a".repeat(200);
    const res = analyzeInput(bigAscii, { maxInputBytes: 100, maxJsonBytes: 100 });
    expect(res.format).toBe("oversized-input");
  });

  it("rejects oversized multibyte Unicode strings via authoritative byte-length check", () => {
    // 40 emoji = 80 UTF-16 code units (< 100), but 160 UTF-8 bytes (> 100)
    const unicode = "🚀".repeat(40);
    const res = analyzeInput(unicode, { maxInputBytes: 100, maxJsonBytes: 100 });
    expect(res.format).toBe("oversized-input");
  });

  it("accepts strings within configured limit", () => {
    const okJson = JSON.stringify({ words: [0] });
    const res = analyzeInput(okJson, { maxInputBytes: 256, maxJsonBytes: 256 });
    expect(res.format).toBe("json-instruction-sample");
  });

  it("handles empty strings safely", () => {
    const res = analyzeInput("");
    expect(res.format).toBe("empty-input");
  });

  it("throws on invalid input-limit configuration", () => {
    expect(() => analyzeInput("{}", { maxInputBytes: NaN })).toThrow(/Invalid configuration/);
  });
});

describe("SEC-013: Aggregate Parser Resource Budgets", () => {
  it("rejects aggregate constant overflow and includes proto ID", () => {
    const buf = buildMultiProtoBudgetFixture({ protoCount: 3, constantsPerProto: 4 });
    expect(() =>
      parseLuauBytecode(buf, { maxConstantsPerProto: 5, maxTotalConstants: 10 })
    ).toThrow(/proto_2.*total constant count/);
  });

  it("rejects aggregate child-reference overflow and includes proto ID", () => {
    const buf = buildMultiProtoBudgetFixture({ protoCount: 3, childrenPerProto: 4 });
    expect(() =>
      parseLuauBytecode(buf, { maxChildProtosPerProto: 5, maxTotalChildReferences: 10 })
    ).toThrow(/proto_2.*total child prototype references/);
  });

  it("rejects aggregate debug-local overflow", () => {
    const buf = buildMultiProtoBudgetFixture({ protoCount: 3, locvarsPerProto: 4 });
    expect(() =>
      parseLuauBytecode(buf, { maxLocvarsPerProto: 5, maxTotalDebugLocvars: 10 })
    ).toThrow(/proto_2.*total debug local variables/);
  });

  it("rejects aggregate debug-upvalue overflow", () => {
    const buf = buildMultiProtoBudgetFixture({ protoCount: 3, upvalsPerProto: 4 });
    expect(() =>
      parseLuauBytecode(buf, { maxUpvalsPerProto: 5, maxTotalDebugUpvals: 10 })
    ).toThrow(/proto_2.*total debug upvalues/);
  });

  it("accepts inputs exactly at configured aggregate limits", () => {
    const buf = buildMultiProtoBudgetFixture({ protoCount: 2, constantsPerProto: 5 });
    const parsed = parseLuauBytecode(buf, { maxConstantsPerProto: 5, maxTotalConstants: 10 });
    expect(parsed.prototypes).toHaveLength(2);
  });

  it("rejects inputs just above configured aggregate limits", () => {
    const buf = buildMultiProtoBudgetFixture({ protoCount: 2, constantsPerProto: 5 });
    expect(() =>
      parseLuauBytecode(buf, { maxConstantsPerProto: 5, maxTotalConstants: 9 })
    ).toThrow(/Resource exhaustion/);
  });
});

describe("SEC-014: Opcode Registry Immutability", () => {
  it("prevents external mutation through get() and list()", () => {
    const reg = new OpcodeRegistry([
      {
        code: 1,
        name: "LOADNIL",
        encoding: "ABC",
        auxWords: 0,
        controlFlow: "next",
        minVersion: 3
      }
    ]);

    const fetched = reg.get(1)! as OpcodeSpec;
    expect(() => {
      fetched.name = "MUTATED";
    }).toThrow();
    expect(() => {
      fetched.encoding = "RAW";
    }).toThrow();
    expect(() => {
      fetched.auxWords = 5;
    }).toThrow();
    expect(() => {
      fetched.controlFlow = "return";
    }).toThrow();
    expect(() => {
      fetched.minVersion = 99;
    }).toThrow();

    const listed = reg.list()[0] as OpcodeSpec;
    expect(() => {
      listed.name = "MUTATED_LIST";
    }).toThrow();

    expect(reg.get(1)?.name).toBe("LOADNIL");
  });
});

describe("SEC-015 & SEC-017: Configuration & Varint Limit Validation", () => {
  it("rejects NaN, Infinity, negative, fractional, and unsafe integer limits", () => {
    const bad = [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1];
    for (const val of bad) {
      expect(() => new BinaryReader(new Uint8Array(0), { maxBytes: val })).toThrow(
        /Invalid configuration/
      );
    }
  });

  it("rejects impossible limit relationships", () => {
    expect(() =>
      new BinaryReader(new Uint8Array(0), { maxStringLength: 1024, maxReadLength: 512 })
    ).toThrow(/Invalid configuration/);
    expect(() =>
      parseLuauBytecode(new Uint8Array([0x04]), {
        maxConstantsPerProto: 100,
        maxTotalConstants: 50
      })
    ).toThrow(/Invalid configuration/);
  });

  it("enforces maxVarIntBytes <= 8 and accepts 8-byte valid varints", () => {
    expect(() => new BinaryReader(new Uint8Array(0), { maxVarIntBytes: 9 })).toThrow(
      /Invalid configuration/
    );
    const maxSafe = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f]);
    const reader = new BinaryReader(maxSafe, { maxVarIntBytes: 8 });
    expect(Number.isSafeInteger(reader.readVarInt())).toBe(true);
  });
});
