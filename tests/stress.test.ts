import { afterAll, describe, expect, it } from "vitest";
import { decodeWords, OpcodeRegistry } from "../src/backends/standard/decoder";
import { parseLuauBytecode } from "../src/backends/standard/parser";
import { analyzeInput } from "../src/core/pipeline";

export interface StressTestRecord {
  testName: string;
  inputSizeBytes: number;
  expectedBehavior: string;
  actualBehavior: string;
  durationMs: number;
  passed: boolean;
}

export const stressTestRecords: StressTestRecord[] = [];

export function getStressTestReport(): ReadonlyArray<StressTestRecord> {
  return stressTestRecords.map((r) => ({ ...r }));
}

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

function buildSyntheticLuacV4(
  protoCount: number,
  instructionsPerProto: number,
  stringCount: number,
  deepChain = false
): Uint8Array {
  const bytes: number[] = [0x04, 0x01];
  bytes.push(...encodeVarInt(stringCount));
  for (let i = 0; i < stringCount; i++) {
    const s = `str_${i}`;
    bytes.push(...encodeVarInt(s.length));
    for (let j = 0; j < s.length; j++) bytes.push(s.charCodeAt(j));
  }

  bytes.push(...encodeVarInt(protoCount));
  for (let p = 0; p < protoCount; p++) {
    bytes.push(4, 0, 0, 0, 0, 0);
    bytes.push(...encodeVarInt(instructionsPerProto));
    for (let i = 0; i < instructionsPerProto; i++) {
      if (i === instructionsPerProto - 1) {
        bytes.push(0x16, 0x00, 0x01, 0x00);
      } else {
        bytes.push(0x04, 0x00, 0x01, 0x00);
      }
    }
    bytes.push(0x00);
    if (deepChain && p > 0) {
      bytes.push(0x01, ...encodeVarInt(p - 1));
    } else {
      bytes.push(0x00);
    }
    bytes.push(0x01, 0x00, 0x00, 0x00);
  }
  bytes.push(...encodeVarInt(protoCount - 1));
  return new Uint8Array(bytes);
}

describe("SEC-001B Repeatable Stress Tests", () => {
  const record = (
    testName: string,
    inputSizeBytes: number,
    expectedBehavior: string,
    fn: () => { ok: boolean; actual: string }
  ) => {
    const t0 = performance.now();
    const res = fn();
    const durationMs = Number((performance.now() - t0).toFixed(3));
    stressTestRecords.push({
      testName,
      inputSizeBytes,
      expectedBehavior,
      actualBehavior: res.actual,
      durationMs,
      passed: res.ok
    });
    expect(res.ok).toBe(true);
  };

  afterAll(() => {
    if (stressTestRecords.length > 0) {
      console.table(stressTestRecords);
    }
  });

  it("1. small valid input", () => {
    const buf = buildSyntheticLuacV4(1, 4, 1);
    record("small-valid-input", buf.byteLength, "Parses 1 proto cleanly", () => {
      const res = analyzeInput(buf);
      return { ok: res.prototypes.length === 1, actual: `protos=${res.prototypes.length}` };
    });
  });

  it("2. large valid input within configured limits", () => {
    const buf = buildSyntheticLuacV4(10, 500, 100);
    record("large-valid-input", buf.byteLength, "Parses 10 protos x 500 insns", () => {
      const res = analyzeInput(buf);
      return { ok: res.prototypes.length === 10, actual: `protos=${res.prototypes.length}` };
    });
  });

  it("3. input just above configured limits", () => {
    const buf = buildSyntheticLuacV4(1, 4, 1);
    record("above-limit-input", buf.byteLength, "Rejects oversized input", () => {
      const res = analyzeInput(buf, { maxInputBytes: buf.byteLength - 1, maxJsonBytes: buf.byteLength - 1 });
      return { ok: res.format === "oversized-input", actual: `format=${res.format}` };
    });
  });

  it("4. random binary input", () => {
    const buf = new Uint8Array(4096);
    for (let i = 0; i < buf.length; i++) buf[i] = (i * 73 + 19) & 0xff;
    record("random-binary-input", buf.byteLength, "Safely rejects or warns without crash", () => {
      const res = analyzeInput(buf);
      return { ok: typeof res.format === "string", actual: `format=${res.format}` };
    });
  });

  it("5. repeated malformed inputs", () => {
    const bad = new Uint8Array([0x04, 0x01, 0xff, 0xff, 0xff]);
    record("repeated-malformed-inputs", bad.byteLength * 200, "200 iterations fail safely", () => {
      for (let i = 0; i < 200; i++) {
        const res = analyzeInput(bad);
        if (res.prototypes.length !== 0) return { ok: false, actual: "unexpected proto" };
      }
      return { ok: true, actual: "200/200 rejected safely" };
    });
  });

  it("6. maximum permitted AUX instruction size (auxWords = 8)", () => {
    const reg = new OpcodeRegistry([
      { code: 1, name: "MAX_AUX_OP", encoding: "ABC", auxWords: 8 }
    ]);
    const words = [1, 10, 20, 30, 40, 50, 60, 70, 80];
    record("max-aux-instruction", words.length * 4, "Decodes 1 instruction with 8 AUX words", () => {
      const decoded = decodeWords(words, reg);
      return {
        ok: decoded.length === 1 && decoded[0].aux.length === 8,
        actual: `decoded=${decoded.length}, aux=${decoded[0]?.aux.length}`
      };
    });
  });

  it("7. large prototype collections", () => {
    const buf = buildSyntheticLuacV4(500, 2, 10);
    record("large-proto-collection", buf.byteLength, "Parses 500 prototypes", () => {
      const parsed = parseLuauBytecode(buf);
      return { ok: parsed.prototypes.length === 500, actual: `protos=${parsed.prototypes.length}` };
    });
  });

  it("8. large string tables", () => {
    const buf = buildSyntheticLuacV4(1, 2, 2000);
    record("large-string-table", buf.byteLength, "Parses 2000 strings", () => {
      const parsed = parseLuauBytecode(buf);
      return { ok: parsed.stringTable.length === 2000, actual: `strings=${parsed.stringTable.length}` };
    });
  });

  it("9. deep prototype relationships", () => {
    const buf = buildSyntheticLuacV4(200, 2, 5, true);
    record("deep-proto-chain", buf.byteLength, "Parses 200-deep acyclic chain", () => {
      const parsed = parseLuauBytecode(buf);
      return { ok: parsed.prototypes.length === 200, actual: `chain=${parsed.prototypes.length}` };
    });
  });
});
