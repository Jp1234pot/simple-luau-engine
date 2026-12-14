import { BinaryReader, validatePositiveLimit } from "../../core/binary-reader";
import {
  getOpcodeRegistryForVersion,
  MIN_SUPPORTED_BYTECODE_VERSION,
  MAX_SUPPORTED_BYTECODE_VERSION
} from "../../core/registry";
import type {
  AnalysisWarning,
  Constant,
  ParserLimits,
  Prototype
} from "../../core/types";
import {
  bindPrototypeInstructionMetadata,
  decodeWords,
  validateJumpTargets
} from "./decoder";

/**
 * Default parser resource limits.
 * Override any field via `parseLuauBytecode(bytes, { ... })` or
 * `analyzeInput(input, { parserLimits: { ... } })`.
 */
export const DEFAULT_PARSER_LIMITS: ParserLimits = {
  maxInputBytes: 16 * 1024 * 1024,
  maxStringCount: 50_000,
  maxStringLength: 1 * 1024 * 1024,
  maxTotalStringBytes: 8 * 1024 * 1024,
  maxProtoCount: 10_000,
  maxInstructionsPerProto: 100_000,
  maxTotalInstructions: 500_000,
  maxConstantsPerProto: 50_000,
  maxTotalConstants: 500_000,
  maxChildProtosPerProto: 10_000,
  maxTotalChildReferences: 250_000,
  maxLocvarsPerProto: 10_000,
  maxTotalDebugLocvars: 100_000,
  maxUpvalsPerProto: 255,
  maxTotalDebugUpvals: 100_000,
  maxTypeInfoSize: 1 * 1024 * 1024
};

export function resolveAndValidateParserLimits(
  partialLimits?: Partial<ParserLimits>
): ParserLimits {
  const merged: ParserLimits = { ...DEFAULT_PARSER_LIMITS };

  if (partialLimits !== undefined) {
    if (!partialLimits || typeof partialLimits !== "object" || Array.isArray(partialLimits)) {
      throw new Error("Invalid configuration: parserLimits must be a plain object");
    }
    for (const key of Object.keys(DEFAULT_PARSER_LIMITS) as (keyof ParserLimits)[]) {
      if (partialLimits[key] !== undefined) {
        merged[key] = validatePositiveLimit(partialLimits[key] as number, `parserLimits.${key}`);
      }
    }
  }

  for (const key of Object.keys(merged) as (keyof ParserLimits)[]) {
    validatePositiveLimit(merged[key], `parserLimits.${key}`);
  }

  if (merged.maxStringLength > merged.maxTotalStringBytes) {
    throw new Error(
      `Invalid configuration: maxStringLength (${merged.maxStringLength}) cannot exceed maxTotalStringBytes (${merged.maxTotalStringBytes})`
    );
  }
  if (merged.maxInstructionsPerProto > merged.maxTotalInstructions) {
    throw new Error(
      `Invalid configuration: maxInstructionsPerProto (${merged.maxInstructionsPerProto}) cannot exceed maxTotalInstructions (${merged.maxTotalInstructions})`
    );
  }
  if (merged.maxConstantsPerProto > merged.maxTotalConstants) {
    throw new Error(
      `Invalid configuration: maxConstantsPerProto (${merged.maxConstantsPerProto}) cannot exceed maxTotalConstants (${merged.maxTotalConstants})`
    );
  }
  if (merged.maxChildProtosPerProto > merged.maxTotalChildReferences) {
    throw new Error(
      `Invalid configuration: maxChildProtosPerProto (${merged.maxChildProtosPerProto}) cannot exceed maxTotalChildReferences (${merged.maxTotalChildReferences})`
    );
  }
  if (merged.maxLocvarsPerProto > merged.maxTotalDebugLocvars) {
    throw new Error(
      `Invalid configuration: maxLocvarsPerProto (${merged.maxLocvarsPerProto}) cannot exceed maxTotalDebugLocvars (${merged.maxTotalDebugLocvars})`
    );
  }
  if (merged.maxUpvalsPerProto > merged.maxTotalDebugUpvals) {
    throw new Error(
      `Invalid configuration: maxUpvalsPerProto (${merged.maxUpvalsPerProto}) cannot exceed maxTotalDebugUpvals (${merged.maxTotalDebugUpvals})`
    );
  }

  return merged;
}

export interface ParsedLuauBytecode {
  version: number;
  typesVersion?: number;
  stringTable: string[];
  prototypes: Prototype[];
  mainProtoId: number;
  warnings: AnalysisWarning[];
}

const LBC_CONSTANT_NIL = 0;
const LBC_CONSTANT_BOOLEAN = 1;
const LBC_CONSTANT_NUMBER = 2;
const LBC_CONSTANT_STRING = 3;
const LBC_CONSTANT_IMPORT = 4;
const LBC_CONSTANT_TABLE = 5;
const LBC_CONSTANT_CLOSURE = 6;
const LBC_CONSTANT_VECTOR = 7;

function resolveImportPath(
  id: number,
  constants: Constant[]
): string {
  const count = (id >>> 30) & 0x3;
  const idx0 = (id >>> 20) & 0x3ff;
  const idx1 = (id >>> 10) & 0x3ff;
  const idx2 = id & 0x3ff;
  const indices = [idx0, idx1, idx2].slice(0, count);
  const parts = indices.map((idx) => {
    const c = constants[idx];
    return c && typeof c.value === "string" ? c.value : `K(${idx})`;
  });
  return parts.join(".");
}

function readBoolean(reader: BinaryReader, context: string): boolean {
  const value = reader.readU8();
  if (value !== 0 && value !== 1) {
    throw new Error(
      `Invalid input: ${context} must be encoded as 0 or 1 (received ${value})`
    );
  }
  return value === 1;
}

function resolveStringRef(
  index: number,
  stringTable: string[],
  context: string
): string | undefined {
  if (index === 0) return undefined;
  if (index > stringTable.length) {
    throw new Error(
      `Invalid string table index ${index} out of range in ${context} (table size: ${stringTable.length})`
    );
  }
  return stringTable[index - 1];
}

function accumulateChecked(
  current: number,
  delta: number,
  limit: number,
  label: string,
  protoId: number
): number {
  const next = current + delta;
  if (!Number.isSafeInteger(next) || next > limit) {
    throw new Error(
      `Resource exhaustion: proto_${protoId} ${label} (${next}) exceeds aggregate limit (${limit})`
    );
  }
  return next;
}

/**
 * Iterative DFS cycle detector (0 = unvisited, 1 = visiting, 2 = completed).
 * Avoids JS call-stack exhaustion on deep acyclic prototype chains.
 */
export function detectPrototypeCycle(prototypes: Prototype[]): void {
  const state = new Uint8Array(prototypes.length);
  const stack: Array<{ id: number; nextChildIdx: number }> = [];

  for (let startId = 0; startId < prototypes.length; startId++) {
    if (state[startId] !== 0) continue;

    state[startId] = 1;
    stack.push({ id: startId, nextChildIdx: 0 });

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const childIds = prototypes[top.id].childIds ?? [];

      if (top.nextChildIdx < childIds.length) {
        const cid = childIds[top.nextChildIdx++];
        if (state[cid] === 1) {
          throw new Error(
            `Invalid input: cyclic child prototype reference involving proto_${cid}`
          );
        }
        if (state[cid] === 0) {
          state[cid] = 1;
          stack.push({ id: cid, nextChildIdx: 0 });
        }
      } else {
        state[top.id] = 2;
        stack.pop();
      }
    }
  }
}

export function parseLuauBytecode(
  bytes: Uint8Array,
  partialLimits?: Partial<ParserLimits>
): ParsedLuauBytecode {
  const limits = resolveAndValidateParserLimits(partialLimits);

  const reader = new BinaryReader(bytes, {
    maxBytes: limits.maxInputBytes,
    maxStringLength: limits.maxStringLength,
    maxReadLength: Math.max(limits.maxStringLength, limits.maxTypeInfoSize)
  });

  const warnings: AnalysisWarning[] = [];

  if (reader.remaining === 0) {
    throw new Error("Invalid input: empty bytecode buffer");
  }

  const version = reader.readU8();
  if (version === 0) {
    const errMsg = reader.readUtf8String(
      Math.min(reader.remaining, limits.maxStringLength)
    );
    throw new Error(`Luau compilation error payload: ${errMsg}`);
  }

  if (
    version < MIN_SUPPORTED_BYTECODE_VERSION ||
    version > MAX_SUPPORTED_BYTECODE_VERSION
  ) {
    throw new Error(
      `Unsupported format: Luau bytecode version ${version} (supported: ${MIN_SUPPORTED_BYTECODE_VERSION}..${MAX_SUPPORTED_BYTECODE_VERSION})`
    );
  }

  let typesVersion: number | undefined;
  if (version >= 4) {
    typesVersion = reader.readU8();
    if (typesVersion < 1 || typesVersion > 3) {
      warnings.push({
        severity: "warning",
        message: `Unexpected Luau type info version ${typesVersion}`
      });
    }
  }

  const stringCount = reader.readVarInt();
  if (stringCount > limits.maxStringCount) {
    throw new Error(
      `Resource exhaustion: String table count (${stringCount}) exceeds limit (${limits.maxStringCount})`
    );
  }

  const stringTable: string[] = [];
  let totalStringBytes = 0;
  for (let i = 0; i < stringCount; i++) {
    const len = reader.readVarInt();
    if (len > limits.maxStringLength) {
      throw new Error(
        `Resource exhaustion: string #${i} length (${len}) exceeds maxStringLength (${limits.maxStringLength})`
      );
    }
    const nextTotal = totalStringBytes + len;
    if (!Number.isSafeInteger(nextTotal) || nextTotal > limits.maxTotalStringBytes) {
      throw new Error(
        `Resource exhaustion: total string table size (${nextTotal} bytes) exceeds limit (${limits.maxTotalStringBytes} bytes)`
      );
    }
    totalStringBytes = nextTotal;
    stringTable.push(reader.readUtf8String(len));
  }

  if (typesVersion === 3) {
    while (!reader.isEOF) {
      const peekPos = reader.position;
      const idx = reader.readU8();
      if (idx === 0) {
        break;
      }
      const nameIdx = reader.readVarInt();
      if (nameIdx === 0 || nameIdx > stringTable.length) {
        reader.seek(peekPos);
        break;
      }
    }
  }

  const protoCount = reader.readVarInt();
  if (protoCount === 0 || protoCount > limits.maxProtoCount) {
    throw new Error(
      `Resource exhaustion: Prototype count (${protoCount}) out of allowed range (1..${limits.maxProtoCount})`
    );
  }

  const registry = getOpcodeRegistryForVersion(version);
  const prototypes: Prototype[] = [];
  let totalInstructions = 0;
  let totalConstants = 0;
  let totalChildReferences = 0;
  let totalDebugLocvars = 0;
  let totalDebugUpvals = 0;

  for (let id = 0; id < protoCount; id++) {
    const maxStackSize = reader.readU8();
    const numParams = reader.readU8();
    const numUpvals = reader.readU8();
    const isVararg = readBoolean(reader, `proto_${id} isVararg`);

    if (numParams > maxStackSize && maxStackSize > 0) {
      throw new Error(
        `Invalid input: inconsistent metadata in proto_${id}: numParams (${numParams}) exceeds maxStackSize (${maxStackSize})`
      );
    }

    let flags: number | undefined;
    if (version >= 4) {
      flags = reader.readU8();
      const typeInfoSize = reader.readVarInt();
      if (typeInfoSize > limits.maxTypeInfoSize) {
        throw new Error(
          `Resource exhaustion: type info size (${typeInfoSize}) in proto_${id} exceeds limit (${limits.maxTypeInfoSize})`
        );
      }
      if (typeInfoSize > 0) {
        reader.readBytes(typeInfoSize);
      }
    }

    const sizeCode = reader.readVarInt();
    if (sizeCode > limits.maxInstructionsPerProto) {
      throw new Error(
        `Resource exhaustion: Instruction count (${sizeCode}) in proto_${id} exceeds maxInstructionsPerProto (${limits.maxInstructionsPerProto})`
      );
    }
    totalInstructions = accumulateChecked(
      totalInstructions,
      sizeCode,
      limits.maxTotalInstructions,
      "total instruction count",
      id
    );

    const words: number[] = [];
    for (let i = 0; i < sizeCode; i++) {
      words.push(reader.readU32());
    }

    const instructions = decodeWords(words, registry);

    const sizeK = reader.readVarInt();
    if (sizeK > limits.maxConstantsPerProto) {
      throw new Error(
        `Resource exhaustion: constant count (${sizeK}) in proto_${id} exceeds maxConstantsPerProto (${limits.maxConstantsPerProto})`
      );
    }
    totalConstants = accumulateChecked(
      totalConstants,
      sizeK,
      limits.maxTotalConstants,
      "total constant count",
      id
    );

    const constants: Constant[] = [];
    for (let k = 0; k < sizeK; k++) {
      const tag = reader.readU8();
      switch (tag) {
        case LBC_CONSTANT_NIL:
          constants.push({ index: k, kind: "nil", value: null });
          break;
        case LBC_CONSTANT_BOOLEAN:
          constants.push({
            index: k,
            kind: "boolean",
            value: readBoolean(reader, `proto_${id}:K(${k}) boolean`)
          });
          break;
        case LBC_CONSTANT_NUMBER:
          constants.push({
            index: k,
            kind: "number",
            value: reader.readF64()
          });
          break;
        case LBC_CONSTANT_STRING: {
          const strId = reader.readVarInt();
          const str =
            resolveStringRef(strId, stringTable, `proto_${id}:K(${k})`) ?? "";
          constants.push({ index: k, kind: "string", value: str });
          break;
        }
        case LBC_CONSTANT_IMPORT: {
          const importId = reader.readU32();
          const resolved = resolveImportPath(importId, constants);
          constants.push({
            index: k,
            kind: "import",
            value: resolved,
            raw: importId
          });
          break;
        }
        case LBC_CONSTANT_TABLE: {
          const keys = reader.readVarInt();
          if (keys > sizeK) {
            throw new Error(
              `Invalid input: table constant key count (${keys}) in proto_${id}:K(${k}) exceeds sizeK (${sizeK})`
            );
          }
          const keyIndices: number[] = [];
          for (let j = 0; j < keys; j++) {
            const keyIdx = reader.readVarInt();
            if (keyIdx >= sizeK) {
              throw new Error(
                `Invalid input: table constant key index ${keyIdx} in proto_${id}:K(${k}) out of range (sizeK=${sizeK})`
              );
            }
            keyIndices.push(keyIdx);
          }
          constants.push({
            index: k,
            kind: "table",
            value: `{${keyIndices.map((idx) => `K(${idx})`).join(", ")}}`,
            raw: keyIndices
          });
          break;
        }
        case LBC_CONSTANT_CLOSURE: {
          const protoId = reader.readVarInt();
          if (protoId >= protoCount) {
            throw new Error(
              `Invalid input: closure constant proto reference ${protoId} in proto_${id}:K(${k}) out of range (protoCount=${protoCount})`
            );
          }
          constants.push({
            index: k,
            kind: "closure",
            value: `proto_${protoId}`,
            raw: protoId
          });
          break;
        }
        case LBC_CONSTANT_VECTOR: {
          if (version < 5) {
            warnings.push({
              severity: "warning",
              message: `Vector constant encountered in bytecode v${version}`,
              location: `proto_${id}:K(${k})`
            });
          }
          const x = reader.readF32();
          const y = reader.readF32();
          const z = reader.readF32();
          const w = reader.readF32();
          constants.push({
            index: k,
            kind: "vector",
            value: `Vector3(${x}, ${y}, ${z})`,
            raw: [x, y, z, w]
          });
          break;
        }
        default:
          throw new Error(
            `Invalid input: unknown constant tag ${tag} in proto_${id} at offset ${reader.position - 1}`
          );
      }
    }

    const sizeP = reader.readVarInt();
    if (sizeP > limits.maxChildProtosPerProto) {
      throw new Error(
        `Resource exhaustion: child prototype count (${sizeP}) in proto_${id} exceeds limit (${limits.maxChildProtosPerProto})`
      );
    }
    totalChildReferences = accumulateChecked(
      totalChildReferences,
      sizeP,
      limits.maxTotalChildReferences,
      "total child prototype references",
      id
    );

    const childIds: number[] = [];
    for (let p = 0; p < sizeP; p++) {
      const childId = reader.readVarInt();
      if (childId >= protoCount) {
        throw new Error(
          `Invalid child prototype ID ${childId} in proto_${id} out of range (protoCount=${protoCount})`
        );
      }
      if (childId === id) {
        throw new Error(`Invalid input: self-referential child prototype ID ${childId} in proto_${id}`);
      }
      childIds.push(childId);
    }

    const lineDefined = reader.readVarInt();
    const debugNameIdx = reader.readVarInt();
    const name =
      resolveStringRef(debugNameIdx, stringTable, `proto_${id}:debugName`) ??
      `proto_${id}`;

    const lineInfoEnabled = readBoolean(reader, `proto_${id} lineInfoEnabled`);
    if (lineInfoEnabled) {
      const lineGapLog2 = reader.readU8();
      if (lineGapLog2 > 24) {
        throw new Error(
          `Invalid input: lineGapLog2 (${lineGapLog2}) out of range in proto_${id}`
        );
      }
      if (sizeCode > 0) {
        const intervals = ((sizeCode - 1) >> lineGapLog2) + 1;
        reader.readBytes(sizeCode);
        reader.readBytes(intervals * 4);
      }
    }

    const debugInfoEnabled = readBoolean(reader, `proto_${id} debugInfoEnabled`);
    if (debugInfoEnabled) {
      const sizeLocvars = reader.readVarInt();
      if (sizeLocvars > limits.maxLocvarsPerProto) {
        throw new Error(
          `Resource exhaustion: debug local variable count (${sizeLocvars}) in proto_${id} exceeds limit (${limits.maxLocvarsPerProto})`
        );
      }
      totalDebugLocvars = accumulateChecked(
        totalDebugLocvars,
        sizeLocvars,
        limits.maxTotalDebugLocvars,
        "total debug local variables",
        id
      );

      for (let i = 0; i < sizeLocvars; i++) {
        const varNameIdx = reader.readVarInt();
        resolveStringRef(varNameIdx, stringTable, `proto_${id}:locvar[${i}]`);
        reader.readVarInt();
        reader.readVarInt();
        reader.readU8();
      }

      const sizeUpvals = reader.readVarInt();
      if (sizeUpvals > limits.maxUpvalsPerProto) {
        throw new Error(
          `Resource exhaustion: debug upvalue count (${sizeUpvals}) in proto_${id} exceeds limit (${limits.maxUpvalsPerProto})`
        );
      }
      totalDebugUpvals = accumulateChecked(
        totalDebugUpvals,
        sizeUpvals,
        limits.maxTotalDebugUpvals,
        "total debug upvalues",
        id
      );

      for (let i = 0; i < sizeUpvals; i++) {
        const upvalNameIdx = reader.readVarInt();
        resolveStringRef(upvalNameIdx, stringTable, `proto_${id}:upval[${i}]`);
      }
    }

    prototypes.push({
      id,
      name,
      maxStackSize,
      numParams,
      numUpvals,
      isVararg,
      flags,
      lineDefined,
      instructions,
      constants,
      children: [],
      childIds
    });
  }

  detectPrototypeCycle(prototypes);

  for (const proto of prototypes) {
    if (proto.childIds) {
      proto.children = proto.childIds.map((cid) => prototypes[cid]);
    }
  }

  // Closure capture ownership and FASTCALL pairing require fully parsed
  // prototype/constant metadata, so validate them only after the graph exists.
  for (const proto of prototypes) {
    const binding = bindPrototypeInstructionMetadata(proto, prototypes);
    proto.instructions = binding.instructions;

    const totalWords = proto.instructions.reduce(
      (end, instruction) => Math.max(end, instruction.pc + instruction.size),
      0
    );
    warnings.push(
      ...binding.warnings,
      ...validateJumpTargets(proto.instructions, totalWords, proto.name)
    );
  }

  if (reader.isEOF) {
    throw new Error("Invalid input: missing main prototype index");
  }
  const mainProtoId = reader.readVarInt();
  if (mainProtoId >= protoCount) {
    throw new Error(
      `Invalid input: mainProtoId (${mainProtoId}) exceeds protoCount (${protoCount})`
    );
  }

  if (!reader.isEOF) {
    warnings.push({
      severity: "info",
      message: `${reader.remaining} trailing bytes after main prototype index`
    });
  }

  return {
    version,
    typesVersion,
    stringTable,
    prototypes,
    mainProtoId,
    warnings
  };
}
