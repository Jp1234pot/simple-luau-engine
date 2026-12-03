import type {
  AnalysisWarning,
  ControlFlowKind,
  Encoding,
  Instruction,
  OpcodeSpec
} from "../../core/types";

export const MAX_AUX_WORDS = 8;

const VALID_ENCODINGS: ReadonlySet<Encoding> = new Set([
  "ABC",
  "AD",
  "E",
  "RAW"
]);

const VALID_CONTROL_FLOW: ReadonlySet<ControlFlowKind> = new Set([
  "next",
  "jump",
  "conditional",
  "return"
]);

export function validateOpcodeSpec(spec: OpcodeSpec): void {
  if (!spec || typeof spec !== "object") {
    throw new Error("Invalid OpcodeSpec: expected an object");
  }

  if (
    !Number.isInteger(spec.code) ||
    spec.code < 0 ||
    spec.code > 255
  ) {
    throw new Error(`Invalid opcode code: ${String(spec.code)}`);
  }

  if (typeof spec.name !== "string" || spec.name.trim().length === 0) {
    throw new Error(
      `Invalid opcode name for code ${spec.code}: must be a non-empty string`
    );
  }

  if (!VALID_ENCODINGS.has(spec.encoding)) {
    throw new Error(
      `Invalid encoding "${String(spec.encoding)}" for opcode ${spec.name} (${spec.code})`
    );
  }

  if (spec.auxWords !== undefined) {
    if (
      !Number.isSafeInteger(spec.auxWords) ||
      spec.auxWords < 0 ||
      spec.auxWords > MAX_AUX_WORDS
    ) {
      throw new Error(
        `Invalid auxWords (${String(spec.auxWords)}) for opcode ${spec.name} (${spec.code})`
      );
    }
  }

  if (
    spec.controlFlow !== undefined &&
    !VALID_CONTROL_FLOW.has(spec.controlFlow)
  ) {
    throw new Error(
      `Invalid controlFlow "${String(spec.controlFlow)}" for opcode ${spec.name} (${spec.code})`
    );
  }

  if (spec.minVersion !== undefined) {
    if (!Number.isSafeInteger(spec.minVersion) || spec.minVersion <= 0) {
      throw new Error(
        `Invalid minVersion (${String(spec.minVersion)}) for opcode ${spec.name} (${spec.code})`
      );
    }
  }
}

function freezeSpecCopy(spec: OpcodeSpec): Readonly<OpcodeSpec> {
  return Object.freeze({
    code: spec.code,
    name: spec.name,
    encoding: spec.encoding,
    auxWords: spec.auxWords,
    description: spec.description,
    controlFlow: spec.controlFlow,
    minVersion: spec.minVersion
  });
}

export class OpcodeRegistry {
  private readonly specs = new Map<number, Readonly<OpcodeSpec>>();

  constructor(specs: OpcodeSpec[]) {
    if (!Array.isArray(specs)) {
      throw new Error("OpcodeRegistry expects an array of OpcodeSpec");
    }

    for (const spec of specs) {
      validateOpcodeSpec(spec);

      if (this.specs.has(spec.code)) {
        throw new Error(`Duplicate opcode: ${spec.code}`);
      }

      this.specs.set(spec.code, freezeSpecCopy(spec));
    }
  }

  get(code: number): Readonly<OpcodeSpec> | undefined {
    const spec = this.specs.get(code);
    return spec ? freezeSpecCopy(spec) : undefined;
  }

  list(): Readonly<OpcodeSpec>[] {
    return [...this.specs.values()].map((spec) => freezeSpecCopy(spec));
  }
}

function signed16(value: number): number {
  return value & 0x8000 ? value - 0x10000 : value;
}

function signed24(value: number): number {
  return value & 0x800000
    ? value - 0x1000000
    : value;
}

function validateInstructionWord(rawWord: number, index: number): number {
  if (
    typeof rawWord !== "number" ||
    !Number.isInteger(rawWord) ||
    rawWord < 0 ||
    rawWord > 0xffffffff
  ) {
    throw new Error(
      `Invalid instruction word at index ${index}: ${String(rawWord)} (must be unsigned 32-bit integer)`
    );
  }
  return rawWord;
}

export function decodeWords(
  words: number[],
  registry: OpcodeRegistry
): Instruction[] {
  if (!Array.isArray(words)) {
    throw new Error("decodeWords expects an array of 32-bit words");
  }

  for (let i = 0; i < words.length; i++) {
    validateInstructionWord(words[i], i);
  }

  const result: Instruction[] = [];
  let pc = 0;

  while (pc < words.length) {
    const word = words[pc];
    const opcode = word & 0xff;
    const spec = registry.get(opcode);

    if (!spec) {
      result.push({
        pc,
        word,
        opcode,
        name: `UNKNOWN_${opcode}`,
        encoding: "RAW",
        aux: [],
        size: 1
      });

      pc += 1;
      continue;
    }

    const auxCount = spec.auxWords ?? 0;
    if (
      !Number.isSafeInteger(auxCount) ||
      auxCount < 0 ||
      auxCount > MAX_AUX_WORDS
    ) {
      throw new Error(
        `Invalid auxWords (${String(auxCount)}) for opcode ${spec.name} at PC ${pc}`
      );
    }

    const size = 1 + auxCount;
    if (!Number.isSafeInteger(size) || size < 1) {
      throw new Error(`Invalid instruction size (${size}) at PC ${pc}`);
    }

    if (pc + size > words.length) {
      throw new Error(
        `Truncated AUX data at PC ${pc}: instruction ${spec.name} requires ${size} word(s), ${words.length - pc} available`
      );
    }

    const a = (word >>> 8) & 0xff;
    const b = (word >>> 16) & 0xff;
    const c = (word >>> 24) & 0xff;

    const d = signed16(word >>> 16);
    const e = signed24(word >>> 8);

    const aux = auxCount > 0 ? words.slice(pc + 1, pc + size) : [];

    const instruction: Instruction = {
      pc,
      word,
      opcode,
      name: spec.name,
      encoding: spec.encoding,
      aux,
      size
    };

    if (spec.encoding === "ABC") {
      Object.assign(instruction, { a, b, c });
    }

    if (spec.encoding === "AD") {
      Object.assign(instruction, { a, d });
    }

    if (spec.encoding === "E") {
      Object.assign(instruction, { e });
    }

    if (
      spec.controlFlow === "jump" ||
      spec.controlFlow === "conditional"
    ) {
      const displacement = spec.encoding === "E" ? e : d;
      instruction.target = pc + 1 + displacement;
    } else if (
      ["FASTCALL", "FASTCALL1", "FASTCALL2", "FASTCALL2K", "FASTCALL3"].includes(spec.name) &&
      c !== undefined
    ) {
      instruction.target = pc + c + 2;
    } else if (spec.name === "LOADB" && c !== undefined && c > 0) {
      instruction.target = pc + 1 + c;
    }

    result.push(instruction);

    const nextPc = pc + size;
    if (nextPc <= pc) {
      throw new Error(`Decoder failed to advance PC at ${pc}`);
    }
    pc = nextPc;
  }

  return result;
}

export function validateJumpTargets(
  instructions: Instruction[],
  totalWords: number,
  locationPrefix?: string
): AnalysisWarning[] {
  const warnings: AnalysisWarning[] = [];
  const validPCs = new Set(instructions.map((ins) => ins.pc));

  for (const ins of instructions) {
    if (ins.target === undefined) continue;

    if (ins.target < 0 || ins.target >= totalWords) {
      warnings.push({
        severity: "warning",
        message: `Out-of-bounds jump target PC ${ins.target} from ${ins.name} at PC ${ins.pc} (stream length ${totalWords})`,
        location: locationPrefix ? `${locationPrefix}:PC ${ins.pc}` : `PC ${ins.pc}`
      });
    } else if (!validPCs.has(ins.target)) {
      warnings.push({
        severity: "warning",
        message: `Unaligned jump target PC ${ins.target} from ${ins.name} at PC ${ins.pc} (lands inside AUX word)`,
        location: locationPrefix ? `${locationPrefix}:PC ${ins.pc}` : `PC ${ins.pc}`
      });
    }
  }

  return warnings;
}
