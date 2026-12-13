import type {
  AnalysisWarning,
  Constant,
  ControlFlowKind,
  Encoding,
  Instruction,
  OpcodeSpec,
  Prototype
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
  "return",
  "skip",
  "fastcall"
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
      size,
      controlFlow: spec.controlFlow
    };

    if (
      spec.controlFlow === "jump" ||
      spec.controlFlow === "conditional"
    ) {
      const displacement = spec.encoding === "E" ? e : d;
      instruction.target = pc + 1 + displacement;
    } else if (spec.controlFlow === "fastcall") {
      // Preserve the legacy raw-decoder continuation estimate for callers
      // that decode isolated word streams. Prototype-aware validation below
      // resolves and verifies the paired CALL before parser/CFG use.
      instruction.target = pc + c + 2;
    } else if (spec.controlFlow === "skip" && c > 0) {
      instruction.target = pc + 1 + c;
    }

    if (spec.encoding === "ABC") {
      Object.assign(instruction, { a, b, c });
    }

    if (spec.encoding === "AD") {
      Object.assign(instruction, { a, d });
    }

    if (spec.encoding === "E") {
      Object.assign(instruction, { e });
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

function warning(
  severity: AnalysisWarning["severity"],
  message: string,
  locationPrefix: string | undefined,
  pc: number
): AnalysisWarning {
  return {
    severity,
    message,
    location: locationPrefix ? `${locationPrefix}:PC ${pc}` : `PC ${pc}`
  };
}

/**
 * Adds prototype-aware ownership metadata without changing raw PCs or word
 * offsets. Closure descriptors remain visible to disassembly but are excluded
 * from executable CFG construction and jump-target validation.
 */
export function bindPrototypeInstructionMetadata(
  prototype: Prototype,
  prototypes: Prototype[]
): { instructions: Instruction[]; warnings: AnalysisWarning[] } {
  const warnings: AnalysisWarning[] = [];
  const byPC = new Map(prototype.instructions.map((instruction) => [
    instruction.pc,
    instruction
  ]));
  const owners = new Map<number, number>();

  const resolveClosureUpvalueCount = (
    instruction: Instruction
  ): number | undefined => {
    if (instruction.d === undefined || instruction.d < 0) {
      warnings.push(warning(
        "error",
        `Invalid closure prototype index ${String(instruction.d)} for ${instruction.name}`,
        prototype.name,
        instruction.pc
      ));
      return undefined;
    }

    let childId: number | undefined;
    if (instruction.name === "NEWCLOSURE") {
      childId = prototype.childIds?.[instruction.d];
      if (childId === undefined) {
        warnings.push(warning(
          "error",
          `NEWCLOSURE child index D=${instruction.d} is out of range (child count ${prototype.childIds?.length ?? 0})`,
          prototype.name,
          instruction.pc
        ));
        return undefined;
      }
    } else {
      const constant: Constant | undefined = prototype.constants[instruction.d];
      if (constant?.kind !== "closure" || typeof constant.raw !== "number") {
        warnings.push(warning(
          "error",
          `DUPCLOSURE constant D=${instruction.d} does not reference a closure prototype`,
          prototype.name,
          instruction.pc
        ));
        return undefined;
      }
      childId = constant.raw;
    }

    const child = prototypes[childId];
    if (!child || child.numUpvals === undefined) {
      warnings.push(warning(
        "error",
        `Closure prototype ${String(childId)} has no resolvable upvalue metadata`,
        prototype.name,
        instruction.pc
      ));
      return undefined;
    }
    return child.numUpvals;
  };

  for (const instruction of prototype.instructions) {
    if (instruction.name !== "NEWCLOSURE" && instruction.name !== "DUPCLOSURE") {
      continue;
    }

    const captureCount = resolveClosureUpvalueCount(instruction);
    if (captureCount === undefined) continue;

    for (let offset = 1; offset <= captureCount; offset++) {
      const capturePC = instruction.pc + offset;
      const descriptor = byPC.get(capturePC);

      if (owners.has(capturePC)) {
        warnings.push(warning(
          "error",
          `Closure descriptor slot at PC ${capturePC} is claimed by multiple closure instructions`,
          prototype.name,
          capturePC
        ));
        continue;
      }

      // Reserve the expected raw word even when malformed. A bad descriptor
      // must not accidentally become executable code or a legal branch target.
      owners.set(capturePC, instruction.pc);

      if (!descriptor || descriptor.name !== "CAPTURE" || descriptor.size !== 1) {
        warnings.push(warning(
          "error",
          `${instruction.name} at PC ${instruction.pc} requires CAPTURE descriptor at PC ${capturePC}`,
          prototype.name,
          instruction.pc
        ));
        continue;
      }

      const captureKind = descriptor.a;
      if (captureKind !== 0 && captureKind !== 1 && captureKind !== 2) {
        warnings.push(warning(
          "error",
          `Invalid CAPTURE kind ${String(captureKind)} at PC ${capturePC}; expected LCT_VAL(0), LCT_REF(1), or LCT_UPVAL(2)`,
          prototype.name,
          capturePC
        ));
      } else if (instruction.name === "DUPCLOSURE" && captureKind === 1) {
        warnings.push(warning(
          "error",
          `DUPCLOSURE at PC ${instruction.pc} cannot use LCT_REF capture at PC ${capturePC}`,
          prototype.name,
          capturePC
        ));
      }

    }
  }

  const instructions = prototype.instructions.map((instruction) => {
    const ownerPC = owners.get(instruction.pc);
    if (ownerPC !== undefined) {
      return { ...instruction, isCaptureSlot: true, captureOwnerPC: ownerPC };
    }
    // Even an orphan CAPTURE is a malformed pseudo-instruction, never a
    // standalone executable opcode.
    return instruction.name === "CAPTURE"
      ? { ...instruction, isCaptureSlot: true }
      : { ...instruction };
  });

  for (const instruction of instructions) {
    if (instruction.name === "CAPTURE" && !owners.has(instruction.pc)) {
      warnings.push(warning(
        "error",
        `Orphan CAPTURE descriptor at PC ${instruction.pc} is not owned by NEWCLOSURE or DUPCLOSURE`,
        prototype.name,
        instruction.pc
      ));
    }
  }

  // FASTCALL C points to the paired CALL using the next-word-relative
  // convention defined by BytecodeBuilder.cpp: insns[i + 1 + C].
  const instructionByPC = new Map(instructions.map((instruction) => [
    instruction.pc,
    instruction
  ]));

  const withFastcallPairs = instructions.map((instruction) => {
    if (instruction.controlFlow !== "fastcall") return instruction;

    if (instruction.c === undefined || instruction.c < 0) {
      warnings.push(warning(
        "error",
        `${instruction.name} has no valid C skip displacement`,
        prototype.name,
        instruction.pc
      ));
      return { ...instruction, target: undefined };
    }

    const callPC = instruction.pc + 1 + instruction.c;
    const pairedCall = instructionByPC.get(callPC);

    if (!pairedCall || pairedCall.isCaptureSlot) {
      warnings.push(warning(
        "error",
        `${instruction.name} paired CALL target PC ${callPC} is missing or misaligned`,
        prototype.name,
        instruction.pc
      ));
      return { ...instruction, target: undefined };
    }

    if (pairedCall.name !== "CALL") {
      warnings.push(warning(
        "error",
        `${instruction.name} at PC ${instruction.pc} targets ${pairedCall.name} at PC ${callPC}; expected CALL`,
        prototype.name,
        instruction.pc
      ));
      return { ...instruction, target: undefined };
    }

    const continuationPC = pairedCall.pc + pairedCall.size;
    return {
      ...instruction,
      fastcallCallPC: callPC,
      fastcallContinuationPC: continuationPC,
      target: continuationPC
    };
  });

  return { instructions: withFastcallPairs, warnings };
}

export function validateJumpTargets(
  instructions: Instruction[],
  totalWords: number,
  locationPrefix?: string
): AnalysisWarning[] {
  const warnings: AnalysisWarning[] = [];
  const validPCs = new Set(
    instructions
      .filter((instruction) => !instruction.isCaptureSlot)
      .map((instruction) => instruction.pc)
  );
  const capturePCs = new Set(
    instructions
      .filter((instruction) => instruction.isCaptureSlot)
      .map((instruction) => instruction.pc)
  );

  for (const ins of instructions) {
    if (ins.target === undefined) continue;

    if (ins.target < 0 || ins.target >= totalWords) {
      warnings.push(warning(
        "error",
        `Out-of-bounds jump target PC ${ins.target} from ${ins.name} at PC ${ins.pc} (stream length ${totalWords})`,
        locationPrefix,
        ins.pc
      ));
    } else if (capturePCs.has(ins.target)) {
      warnings.push(warning(
        "error",
        `Invalid jump target PC ${ins.target} from ${ins.name} at PC ${ins.pc}: target is a closure-owned CAPTURE slot (owner PC ${instructions.find((candidate) => candidate.pc === ins.target)?.captureOwnerPC ?? "unknown"})`,
        locationPrefix,
        ins.pc
      ));
    } else if (!validPCs.has(ins.target)) {
      const containingInstruction = instructions.find(
        (candidate) => ins.target! > candidate.pc &&
          ins.target! < candidate.pc + candidate.size
      );
      const message = containingInstruction
        ? `Misaligned jump target PC ${ins.target} from ${ins.name} at PC ${ins.pc} (lands inside AUX word)`
        : `Misaligned jump target PC ${ins.target} from ${ins.name} at PC ${ins.pc} (not an instruction boundary)`;
      warnings.push(warning(
        "error",
        message,
        locationPrefix,
        ins.pc
      ));
    }
  }

  return warnings;
}
