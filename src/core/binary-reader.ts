export type Encoding = "ABC" | "AD" | "E" | "RAW";

export type ControlFlowKind = "next" | "jump" | "conditional" | "return";

export interface OpcodeSpec {
  code: number;
  name: string;
  encoding: Encoding;
  auxWords?: number;
  description?: string;
  controlFlow?: ControlFlowKind;
  minVersion?: number;
}

export interface Instruction {
  pc: number;
  word: number;
  opcode: number;
  name: string;
  encoding: Encoding;
  a?: number;
  b?: number;
  c?: number;
  d?: number;
  e?: number;
  aux: number[];
  size: number;
  target?: number;
}

export interface Constant {
  index: number;
  kind: string;
  value: string | number | boolean | null;
  raw?: unknown;
}

export interface Prototype {
  id: number;
  name?: string;
  maxStackSize?: number;
  numParams?: number;
  numUpvals?: number;
  isVararg?: boolean;
  flags?: number;
  lineDefined?: number;
  instructions: Instruction[];
  constants: Constant[];
  children: Prototype[];
  childIds?: number[];
}

export interface AnalysisWarning {
  severity: "info" | "warning" | "error";
  message: string;
  location?: string;
}

export type InputCategory =
  | "standard-luau"
  | "transformed-luau"
  | "custom-vm"
  | "json-sample"
  | "unsupported";

export interface FormatClassification {
  category: InputCategory;
  formatLabel: string;
  version?: number;
  reasons: string[];
}

export interface AnalysisResult {
  format: string;
  version?: number;
  prototypes: Prototype[];
  disassembly: string;
  pseudocode: string;
  warnings: AnalysisWarning[];
  confidence: number;
}

export interface BinaryReaderLimits {
  maxBytes?: number;
  maxStringLength?: number;
  maxReadLength?: number;
  maxVarIntBytes?: number;
}

export interface ParserLimits {
  maxInputBytes: number;
  maxStringCount: number;
  maxStringLength: number;
  maxTotalStringBytes: number;
  maxProtoCount: number;
  maxInstructionsPerProto: number;
  maxTotalInstructions: number;
  maxConstantsPerProto: number;
  maxTotalConstants: number;
  maxChildProtosPerProto: number;
  maxTotalChildReferences: number;
  maxLocvarsPerProto: number;
  maxTotalDebugLocvars: number;
  maxUpvalsPerProto: number;
  maxTotalDebugUpvals: number;
  maxTypeInfoSize: number;
}

export interface AnalysisOptions {
  maxInputBytes?: number;
  maxJsonBytes?: number;
  parserLimits?: Partial<ParserLimits>;
}
import type { BinaryReaderLimits } from "./types";

export const DEFAULT_MAX_INPUT_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_STRING_LENGTH = 1 * 1024 * 1024;
export const DEFAULT_MAX_READ_LENGTH = 4 * 1024 * 1024;
export const DEFAULT_MAX_VARINT_BYTES = 8;
export const MAX_PERMITTED_VARINT_BYTES = 8;

export function validatePositiveLimit(value: number, name: string): number {
  if (
    typeof value !== "number" ||
    Number.isNaN(value) ||
    !Number.isFinite(value) ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    throw new Error(
      `Invalid configuration: ${name} must be a positive safe integer (received ${String(value)})`
    );
  }
  return value;
}

export class BinaryReader {
  private offset = 0;
  private view: DataView;
  private readonly utf8 = new TextDecoder("utf-8", { fatal: false });
  readonly maxBytes: number;
  readonly maxStringLength: number;
  readonly maxReadLength: number;
  readonly maxVarIntBytes: number;

  constructor(
    private readonly bytes: Uint8Array,
    limitsOrMaxBytes: number | BinaryReaderLimits = DEFAULT_MAX_INPUT_BYTES
  ) {
    const limits: BinaryReaderLimits =
      typeof limitsOrMaxBytes === "number"
        ? { maxBytes: limitsOrMaxBytes }
        : limitsOrMaxBytes;

    this.maxBytes = validatePositiveLimit(
      limits.maxBytes !== undefined ? limits.maxBytes : DEFAULT_MAX_INPUT_BYTES,
      "maxBytes"
    );
    this.maxStringLength = validatePositiveLimit(
      limits.maxStringLength !== undefined
        ? limits.maxStringLength
        : DEFAULT_MAX_STRING_LENGTH,
      "maxStringLength"
    );
    this.maxReadLength = validatePositiveLimit(
      limits.maxReadLength !== undefined
        ? limits.maxReadLength
        : DEFAULT_MAX_READ_LENGTH,
      "maxReadLength"
    );
    this.maxVarIntBytes = validatePositiveLimit(
      limits.maxVarIntBytes !== undefined
        ? limits.maxVarIntBytes
        : DEFAULT_MAX_VARINT_BYTES,
      "maxVarIntBytes"
    );

    if (this.maxVarIntBytes > MAX_PERMITTED_VARINT_BYTES) {
      throw new Error(
        `Invalid configuration: maxVarIntBytes (${this.maxVarIntBytes}) cannot exceed ${MAX_PERMITTED_VARINT_BYTES}`
      );
    }

    if (this.maxStringLength > this.maxReadLength) {
      throw new Error(
        `Invalid configuration: maxStringLength (${this.maxStringLength}) cannot exceed maxReadLength (${this.maxReadLength})`
      );
    }

    if (bytes.byteLength > this.maxBytes) {
      throw new Error(
        `Resource exhaustion: input size (${bytes.byteLength} bytes) exceeds configured limit (${this.maxBytes} bytes)`
      );
    }

    this.view = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength
    );
  }

  get length(): number {
    return this.bytes.length;
  }

  get position(): number {
    return this.offset;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  get isEOF(): boolean {
    return this.offset >= this.bytes.length;
  }

  seek(position: number): void {
    if (
      !Number.isSafeInteger(position) ||
      position < 0 ||
      position > this.bytes.length
    ) {
      throw new Error(`Invalid input: seek position out of range (${position})`);
    }

    this.offset = position;
  }

  readU8(): number {
    this.ensure(1);
    return this.view.getUint8(this.offset++);
  }

  readU32(): number {
    const start = this.offset;
    try {
      this.ensure(4);
      const value = this.view.getUint32(this.offset, true);
      this.offset += 4;
      return value;
    } catch (err) {
      this.offset = start;
      throw err;
    }
  }

  readI32(): number {
    const start = this.offset;
    try {
      this.ensure(4);
      const value = this.view.getInt32(this.offset, true);
      this.offset += 4;
      return value;
    } catch (err) {
      this.offset = start;
      throw err;
    }
  }

  readF32(): number {
    const start = this.offset;
    try {
      this.ensure(4);
      const value = this.view.getFloat32(this.offset, true);
      this.offset += 4;
      return value;
    } catch (err) {
      this.offset = start;
      throw err;
    }
  }

  readF64(): number {
    const start = this.offset;
    try {
      this.ensure(8);
      const value = this.view.getFloat64(this.offset, true);
      this.offset += 8;
      return value;
    } catch (err) {
      this.offset = start;
      throw err;
    }
  }

  /**
   * Reads an unsigned LEB128 variable-length integer without 32-bit bitwise truncation.
   * Restores reader offset on any failure.
   */
  readVarInt(): number {
    const start = this.offset;
    try {
      let result = 0;
      let multiplier = 1;

      for (let count = 1; count <= this.maxVarIntBytes; count++) {
        const byte = this.readU8();
        const lowBits = byte & 0x7f;
        const contribution = lowBits * multiplier;
        const next = result + contribution;

        if (!Number.isSafeInteger(next)) {
          throw new Error(
            `Invalid input: varint integer overflow at offset ${start}`
          );
        }

        result = next;

        if ((byte & 0x80) === 0) {
          return result;
        }

        if (count === this.maxVarIntBytes) {
          throw new Error(
            `Invalid input: varint exceeds maximum encoded length (${this.maxVarIntBytes} bytes) at offset ${start}`
          );
        }

        multiplier *= 128;
      }

      throw new Error(`Invalid input: unterminated varint at offset ${start}`);
    } catch (err) {
      this.offset = start;
      throw err;
    }
  }

  readBytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new Error(`Invalid input: negative or non-integer byte count (${length})`);
    }
    if (length > this.maxReadLength) {
      throw new Error(
        `Resource exhaustion: read length (${length} bytes) exceeds maxReadLength (${this.maxReadLength} bytes)`
      );
    }

    const start = this.offset;
    try {
      this.ensure(length);
      const result = this.bytes.slice(
        this.offset,
        this.offset + length
      );
      this.offset += length;
      return result;
    } catch (err) {
      this.offset = start;
      throw err;
    }
  }

  readUtf8String(length: number): string {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new Error(`Invalid input: negative or non-integer string length (${length})`);
    }
    if (length > this.maxStringLength) {
      throw new Error(
        `Resource exhaustion: string length (${length} bytes) exceeds maxStringLength (${this.maxStringLength} bytes)`
      );
    }
    return this.utf8.decode(this.readBytes(length));
  }

  private ensure(length: number): void {
    if (length > this.remaining) {
      throw new Error(
        `Invalid input: unexpected end of input at offset ${this.offset} (needed ${length} byte(s), remaining ${this.remaining})`
      );
    }
  }
}
