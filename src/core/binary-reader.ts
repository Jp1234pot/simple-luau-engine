import type { BinaryReaderLimits } from "./types";

export const DEFAULT_MAX_INPUT_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_STRING_LENGTH = 1 * 1024 * 1024;
export const DEFAULT_MAX_READ_LENGTH = 4 * 1024 * 1024;
export const DEFAULT_MAX_VARINT_BYTES = 8;
export const MAX_PERMITTED_VARINT_BYTES = 8;

export type BinaryReaderErrorCode =
  | "INVALID_CONFIGURATION"
  | "INVALID_INPUT"
  | "UNEXPECTED_EOF"
  | "RESOURCE_LIMIT"
  | "INTEGER_OVERFLOW"
  | "UNSUPPORTED_ENCODING";

export interface BinaryReaderErrorOptions {
  readonly cause?: unknown;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly requestedLength?: number;
}

export class BinaryReaderError extends Error {
  readonly code: BinaryReaderErrorCode;
  readonly offset: number;
  readonly requestedLength?: number;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: BinaryReaderErrorCode,
    message: string,
    offset: number,
    options?: BinaryReaderErrorOptions
  ) {
    super(
      message,
      options?.cause !== undefined
        ? { cause: options.cause }
        : undefined
    );

    this.name = "BinaryReaderError";
    this.code = code;
    this.offset = offset;
    this.requestedLength = options?.requestedLength;
    this.details = options?.details;

    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const NativeTextDecoder =
  typeof TextDecoder !== "undefined"
    ? TextDecoder
    : undefined;

// Capture intrinsic getters at module evaluation time.

const TypedArrayPrototype =
  Object.getPrototypeOf(Uint8Array.prototype);

const typedArrayToStringTagGetter =
  Object.getOwnPropertyDescriptor(
    TypedArrayPrototype,
    Symbol.toStringTag
  )?.get;

const typedArrayBufferGetter =
  Object.getOwnPropertyDescriptor(
    TypedArrayPrototype,
    "buffer"
  )?.get;

const typedArrayByteOffsetGetter =
  Object.getOwnPropertyDescriptor(
    TypedArrayPrototype,
    "byteOffset"
  )?.get;

const typedArrayByteLengthGetter =
  Object.getOwnPropertyDescriptor(
    TypedArrayPrototype,
    "byteLength"
  )?.get;

const arrayBufferDetachedGetter =
  Object.getOwnPropertyDescriptor(
    ArrayBuffer.prototype,
    "detached"
  )?.get;

const arrayBufferByteLengthGetter =
  Object.getOwnPropertyDescriptor(
    ArrayBuffer.prototype,
    "byteLength"
  )?.get;

const dataViewByteLengthGetter =
  Object.getOwnPropertyDescriptor(
    DataView.prototype,
    "byteLength"
  )?.get;

// A real SharedArrayBuffer brand check.
// Unlike Object.prototype.toString, this cannot be
// spoofed by overriding Symbol.toStringTag.

const sharedArrayBufferByteLengthGetter =
  typeof SharedArrayBuffer !== "undefined"
    ? Object.getOwnPropertyDescriptor(
        SharedArrayBuffer.prototype,
        "byteLength"
      )?.get
    : undefined;

function describeInput(value: unknown): string {
  if (typeof value === "number") {
    return String(value);
  }

  return \`<\${typeof value}>\`;
}

function isSharedArrayBufferLike(
  value: unknown
): boolean {
  if (
    value === null ||
    typeof value !== "object" ||
    !sharedArrayBufferByteLengthGetter
  ) {
    return false;
  }

  try {
    sharedArrayBufferByteLengthGetter.call(value);
    return true;
  } catch {
    return false;
  }
}

function isOrdinaryArrayBuffer(
  value: unknown
): value is ArrayBuffer {
  if (
    value === null ||
    typeof value !== "object" ||
    isSharedArrayBufferLike(value)
  ) {
    return false;
  }

  if (arrayBufferByteLengthGetter) {
    try {
      arrayBufferByteLengthGetter.call(value);
      return true;
    } catch {
      return false;
    }
  }

  return value instanceof ArrayBuffer;
}

function isDetachedArrayBuffer(
  buffer: ArrayBuffer
): boolean {
  if (arrayBufferDetachedGetter) {
    try {
      return Boolean(
        arrayBufferDetachedGetter.call(buffer)
      );
    } catch {
      return true;
    }
  }

  try {
    new DataView(buffer, 0, 0);
    return false;
  } catch {
    return true;
  }
}

export function validatePositiveLimit(
  value: number,
  name: string
): number {
  if (
    typeof value !== "number" ||
    Number.isNaN(value) ||
    !Number.isFinite(value) ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    throw new BinaryReaderError(
      "INVALID_CONFIGURATION",
      \`Invalid configuration: \${name} must be a positive safe integer (received \${describeInput(value)})\`,
      0,
      {
        details: { name, value },
      }
    );
  }

  return value;
}

// Read configuration properties inside one guarded block.
// This prevents hostile getters and Proxy traps from
// escaping the BinaryReaderError contract.

function readLimitsConfiguration(
  value: number | BinaryReaderLimits
): BinaryReaderLimits {
  try {
    if (typeof value === "number") {
      return { maxBytes: value };
    }

    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value)
    ) {
      throw new BinaryReaderError(
        "INVALID_CONFIGURATION",
        "Invalid configuration: limits must be an object or number",
        0,
        {
          details: {
            receivedType:
              value === null ? "null" : typeof value,
          },
        }
      );
    }

    return {
      maxBytes: value.maxBytes,
      maxStringLength: value.maxStringLength,
      maxReadLength: value.maxReadLength,
      maxVarIntBytes: value.maxVarIntBytes,
    };
  } catch (err) {
    if (err instanceof BinaryReaderError) {
      throw err;
    }

    throw new BinaryReaderError(
      "INVALID_CONFIGURATION",
      "Invalid configuration: failed to read limits",
      0,
      { cause: err }
    );
  }
}

// Revalidate the original input bounds after reading
// configuration. Configuration getters may have modified
// or detached the original backing buffer.

function validateInitialBufferBounds(
  buffer: ArrayBuffer,
  byteOffset: number,
  byteLength: number
): void {
  if (isDetachedArrayBuffer(buffer)) {
    throw new BinaryReaderError(
      "INVALID_INPUT",
      "Invalid input: ArrayBuffer became detached during configuration validation",
      0
    );
  }

  let currentBufferLength: number;

  try {
    currentBufferLength =
      arrayBufferByteLengthGetter
        ? arrayBufferByteLengthGetter.call(buffer)
        : buffer.byteLength;
  } catch (err) {
    throw new BinaryReaderError(
      "INVALID_INPUT",
      "Invalid input: backing ArrayBuffer became inaccessible during configuration validation",
      0,
      { cause: err }
    );
  }

  const requiredEnd = byteOffset + byteLength;

  if (currentBufferLength < requiredEnd) {
    throw new BinaryReaderError(
      "INVALID_INPUT",
      \`Invalid input: backing buffer shrank below original view bounds (required \${requiredEnd} bytes, actual \${currentBufferLength} bytes)\`,
      0,
      {
        details: {
          expectedEndOffset: requiredEnd,
          actualBufferByteLength: currentBufferLength,
          originalByteOffset: byteOffset,
          originalViewByteLength: byteLength,
        },
      }
    );
  }
}

/**
 * Input view bounds are captured via intrinsic getters
 * at construction.
 *
 * SharedArrayBuffer-backed views are rejected to prevent
 * concurrent shared-memory mutation.
 *
 * The original ordinary ArrayBuffer remains mutable by
 * its owner; this reader does not guarantee immutable input.
 *
 * readBytes() returns an independent copy.
 */
export class BinaryReader {
  private offset = 0;

  private readonly buffer: ArrayBuffer;
  private readonly baseByteOffset: number;
  private readonly fixedByteLength: number;
  private readonly internalBytes: Uint8Array;
  private readonly view: DataView;
  private readonly utf8: TextDecoder;

  readonly maxBytes: number;
  readonly maxStringLength: number;
  readonly maxReadLength: number;
  readonly maxVarIntBytes: number;

  constructor(
    bytes: Uint8Array,
    limitsOrMaxBytes:
      | number
      | BinaryReaderLimits = DEFAULT_MAX_INPUT_BYTES
  ) {
    if (
      !ArrayBuffer.isView(bytes) ||
      !typedArrayToStringTagGetter ||
      !typedArrayBufferGetter ||
      !typedArrayByteOffsetGetter ||
      !typedArrayByteLengthGetter
    ) {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        "Invalid input: bytes must be a Uint8Array",
        0
      );
    }

    let tag: unknown;

    try {
      tag = typedArrayToStringTagGetter.call(bytes);
    } catch {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        "Invalid input: bytes must be a Uint8Array",
        0
      );
    }

    if (tag !== "Uint8Array") {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        \`Invalid input: bytes must be a Uint8Array (received \${describeInput(tag)})\`,
        0
      );
    }

    let rawBuffer: unknown;
    let initialByteOffset: number;
    let initialByteLength: number;

    try {
      rawBuffer = typedArrayBufferGetter.call(bytes);
      initialByteOffset =
        typedArrayByteOffsetGetter.call(bytes);
      initialByteLength =
        typedArrayByteLengthGetter.call(bytes);
    } catch (err) {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        "Invalid input: failed to inspect Uint8Array backing buffer",
        0,
        { cause: err }
      );
    }

    if (
      isSharedArrayBufferLike(rawBuffer) ||
      !isOrdinaryArrayBuffer(rawBuffer)
    ) {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        "Invalid input: SharedArrayBuffer-backed or non-ArrayBuffer views are not supported",
        0
      );
    }

    if (isDetachedArrayBuffer(rawBuffer)) {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        "Invalid input: ArrayBuffer is detached",
        0
      );
    }

    // Validate configuration before accessing its values
    // elsewhere in the constructor.

    const limits =
      readLimitsConfiguration(limitsOrMaxBytes);

    this.maxBytes = validatePositiveLimit(
      limits.maxBytes !== undefined
        ? limits.maxBytes
        : DEFAULT_MAX_INPUT_BYTES,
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

    if (
      this.maxVarIntBytes >
      MAX_PERMITTED_VARINT_BYTES
    ) {
      throw new BinaryReaderError(
        "INVALID_CONFIGURATION",
        \`Invalid configuration: maxVarIntBytes (\${this.maxVarIntBytes}) cannot exceed \${MAX_PERMITTED_VARINT_BYTES}\`,
        0,
        {
          details: {
            maxVarIntBytes: this.maxVarIntBytes,
            maxPermittedVarIntBytes:
              MAX_PERMITTED_VARINT_BYTES,
          },
        }
      );
    }

    if (
      this.maxStringLength > this.maxReadLength
    ) {
      throw new BinaryReaderError(
        "INVALID_CONFIGURATION",
        \`Invalid configuration: maxStringLength (\${this.maxStringLength}) cannot exceed maxReadLength (\${this.maxReadLength})\`,
        0,
        {
          details: {
            maxStringLength: this.maxStringLength,
            maxReadLength: this.maxReadLength,
          },
        }
      );
    }

    // Configuration getters may have detached or shrunk
    // the original backing buffer. Revalidate its original
    // bounds before creating internal views.

    validateInitialBufferBounds(
      rawBuffer,
      initialByteOffset,
      initialByteLength
    );

    if (initialByteLength > this.maxBytes) {
      throw new BinaryReaderError(
        "RESOURCE_LIMIT",
        \`Resource limit exceeded: input size (\${initialByteLength} bytes) exceeds configured limit (\${this.maxBytes} bytes)\`,
        0,
        {
          requestedLength: initialByteLength,
          details: {
            byteLength: initialByteLength,
            maxBytes: this.maxBytes,
          },
        }
      );
    }

    if (typeof NativeTextDecoder !== "function") {
      throw new BinaryReaderError(
        "INVALID_CONFIGURATION",
        "Unsupported runtime: UTF-8 TextDecoder is unavailable",
        0
      );
    }

    try {
      this.utf8 = new NativeTextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      });
    } catch (err) {
      throw new BinaryReaderError(
        "INVALID_CONFIGURATION",
        "Unsupported runtime: failed to initialize UTF-8 TextDecoder",
        0,
        { cause: err }
      );
    }

    this.buffer = rawBuffer;
    this.baseByteOffset = initialByteOffset;
    this.fixedByteLength = initialByteLength;

    this.internalBytes = new Uint8Array(
      rawBuffer,
      initialByteOffset,
      initialByteLength
    );

    this.view = new DataView(
      rawBuffer,
      initialByteOffset,
      initialByteLength
    );
  }

  get length(): number {
    this.assertBufferIntact(this.offset);
    return this.fixedByteLength;
  }

  get position(): number {
    return this.offset;
  }

  get remaining(): number {
    this.assertBufferIntact(this.offset);

    return Math.max(
      0,
      this.fixedByteLength - this.offset
    );
  }

  get isEOF(): boolean {
    this.assertBufferIntact(this.offset);
    return this.offset >= this.fixedByteLength;
  }

  seek(position: number): void {
    const start = this.offset;

    try {
      this.assertBufferIntact(start);

      if (
        typeof position !== "number" ||
        !Number.isSafeInteger(position) ||
        position < 0 ||
        position > this.fixedByteLength
      ) {
        throw new BinaryReaderError(
          "INVALID_INPUT",
          \`Invalid input: seek position out of range (\${describeInput(position)})\`,
          start,
          {
            details: {
              position,
              length: this.fixedByteLength,
            },
          }
        );
      }

      this.offset = position;
    } catch (err) {
      this.offset = start;
      throw err;
    }
  }

  readU8(): number {
    const start = this.offset;

    try {
      this.ensure(1, start, 1);

      const value = this.view.getUint8(start);
      this.offset = start + 1;

      return value;
    } catch (err) {
      this.offset = start;
      throw this.normalizeBufferError(err, start);
    }
  }

  readU32(): number {
    const start = this.offset;

    try {
      this.ensure(4, start, 4);

      const value = this.view.getUint32(start, true);
      this.offset = start + 4;

      return value;
    } catch (err) {
      this.offset = start;
      throw this.normalizeBufferError(err, start);
    }
  }

  readI32(): number {
    const start = this.offset;

    try {
      this.ensure(4, start, 4);

      const value = this.view.getInt32(start, true);
      this.offset = start + 4;

      return value;
    } catch (err) {
      this.offset = start;
      throw this.normalizeBufferError(err, start);
    }
  }

  readF32(): number {
    const start = this.offset;

    try {
      this.ensure(4, start, 4);

      const value = this.view.getFloat32(start, true);
      this.offset = start + 4;

      return value;
    } catch (err) {
      this.offset = start;
      throw this.normalizeBufferError(err, start);
    }
  }

  readF64(): number {
    const start = this.offset;

    try {
      this.ensure(8, start, 8);

      const value = this.view.getFloat64(start, true);
      this.offset = start + 8;

      return value;
    } catch (err) {
      this.offset = start;
      throw this.normalizeBufferError(err, start);
    }
  }

  readVarInt(): number {
    const start = this.offset;

    try {
      this.assertBufferIntact(start);

      let result = 0;
      let multiplier = 1;

      for (
        let count = 1;
        count <= this.maxVarIntBytes;
        count++
      ) {
        const byte = this.readU8();

        const hasMore = (byte & 0x80) !== 0;
        const lowBits = byte & 0x7f;

        // Distinguish a configured limit from the
        // maximum permitted protocol encoding length.

        if (
          count === this.maxVarIntBytes &&
          hasMore
        ) {
          const errorCode =
            this.maxVarIntBytes <
            MAX_PERMITTED_VARINT_BYTES
              ? "RESOURCE_LIMIT"
              : "INVALID_INPUT";

          throw new BinaryReaderError(
            errorCode,
            \`Invalid varint: encoded length exceeds \${this.maxVarIntBytes} byte(s) at offset \${start}\`,
            start,
            {
              details: {
                byteCount: count,
                maxVarIntBytes: this.maxVarIntBytes,
                maxPermittedVarIntBytes:
                  MAX_PERMITTED_VARINT_BYTES,
              },
            }
          );
        }

        // Reject non-canonical encodings.

        if (
          count > 1 &&
          lowBits === 0 &&
          !hasMore
        ) {
          throw new BinaryReaderError(
            "INVALID_INPUT",
            \`Invalid input: non-canonical varint encoding at offset \${start}\`,
            start,
            {
              details: {
                byteCount: count,
              },
            }
          );
        }

        // An unsigned 8-byte varint must fit inside
        // Number.MAX_SAFE_INTEGER.

        if (
          count === 8 &&
          lowBits > 0x0f
        ) {
          throw new BinaryReaderError(
            "INTEGER_OVERFLOW",
            \`Integer overflow: varint exceeds Number.MAX_SAFE_INTEGER at offset \${start}\`,
            start,
            {
              details: {
                byteCount: count,
              },
            }
          );
        }

        const next =
          result + lowBits * multiplier;

        if (!Number.isSafeInteger(next)) {
          throw new BinaryReaderError(
            "INTEGER_OVERFLOW",
            \`Integer overflow: varint exceeds Number.MAX_SAFE_INTEGER at offset \${start}\`,
            start,
            {
              details: {
                byteCount: count,
              },
            }
          );
        }

        result = next;

        if (!hasMore) {
          return result;
        }

        multiplier *= 128;
      }

      throw new BinaryReaderError(
        "INVALID_INPUT",
        \`Invalid input: unterminated varint at offset \${start}\`,
        start
      );
    } catch (err) {
      this.offset = start;

      if (err instanceof BinaryReaderError) {
        // Preserve the nested error as cause.
        // The outer varint error intentionally has
        // requestedLength undefined.

        throw new BinaryReaderError(
          err.code,
          err.message,
          start,
          {
            cause: err,
            details: err.details,
          }
        );
      }

      throw new BinaryReaderError(
        "INVALID_INPUT",
        \`Invalid input: failed to read varint at offset \${start}\`,
        start,
        {
          cause: err,
        }
      );
    }
  }

  readBytes(length: number): Uint8Array {
    const start = this.offset;

    try {
      this.assertBufferIntact(start);

      if (
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 0
      ) {
        throw new BinaryReaderError(
          "INVALID_INPUT",
          \`Invalid input: negative or non-integer byte count (\${describeInput(length)})\`,
          start,
          {
            details: { length },
          }
        );
      }

      if (length > this.maxReadLength) {
        throw new BinaryReaderError(
          "RESOURCE_LIMIT",
          \`Resource limit exceeded: read length (\${length} bytes) exceeds maxReadLength (\${this.maxReadLength} bytes)\`,
          start,
          {
            requestedLength: length,
            details: {
              length,
              maxReadLength: this.maxReadLength,
            },
          }
        );
      }

      this.ensure(length, start, length);

      const copy = new Uint8Array(length);

      copy.set(
        this.internalBytes.subarray(
          start,
          start + length
        )
      );

      this.offset = start + length;

      return copy;
    } catch (err) {
      this.offset = start;
      throw this.normalizeBufferError(err, start);
    }
  }

  readUtf8String(length: number): string {
    const start = this.offset;

    try {
      this.assertBufferIntact(start);

      if (
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 0
      ) {
        throw new BinaryReaderError(
          "INVALID_INPUT",
          \`Invalid input: negative or non-integer string length (\${describeInput(length)})\`,
          start,
          {
            details: { length },
          }
        );
      }

      if (length > this.maxStringLength) {
        throw new BinaryReaderError(
          "RESOURCE_LIMIT",
          \`Resource limit exceeded: string length (\${length} bytes) exceeds maxStringLength (\${this.maxStringLength} bytes)\`,
          start,
          {
            requestedLength: length,
            details: {
              length,
              maxStringLength: this.maxStringLength,
            },
          }
        );
      }

      this.ensure(length, start, length);

      const slice = this.internalBytes.subarray(
        start,
        start + length
      );

      let decoded: string;

      try {
        decoded = this.utf8.decode(slice);
      } catch (decodeErr) {
        // Re-check buffer integrity so detachment or
        // shrinkage is not misclassified as bad UTF-8.

        this.assertBufferIntact(start);

        throw new BinaryReaderError(
          "INVALID_INPUT",
          \`Invalid input: malformed UTF-8 sequence at offset \${start}\`,
          start,
          {
            cause: decodeErr,
            requestedLength: length,
          }
        );
      }

      this.offset = start + length;

      return decoded;
    } catch (err) {
      this.offset = start;
      throw this.normalizeBufferError(err, start);
    }
  }

  private normalizeBufferError(
    err: unknown,
    errOffset: number
  ): Error {
    if (err instanceof BinaryReaderError) {
      return err;
    }

    this.assertBufferIntact(errOffset);

    return new BinaryReaderError(
      "INVALID_INPUT",
      \`Invalid input: unexpected buffer access error at offset \${errOffset}\`,
      errOffset,
      {
        cause: err,
      }
    );
  }

  private assertBufferIntact(
    errOffset: number
  ): void {
    if (isDetachedArrayBuffer(this.buffer)) {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        "Invalid input: backing ArrayBuffer was detached",
        errOffset
      );
    }

    let currentBufferLength: number;
    let currentViewLength: number;

    try {
      currentBufferLength =
        arrayBufferByteLengthGetter
          ? arrayBufferByteLengthGetter.call(
              this.buffer
            )
          : this.buffer.byteLength;

      currentViewLength =
        dataViewByteLengthGetter
          ? dataViewByteLengthGetter.call(
              this.view
            )
          : this.view.byteLength;
    } catch (err) {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        "Invalid input: backing buffer became inaccessible or out of bounds",
        errOffset,
        { cause: err }
      );
    }

    // Always enforce the original construction bounds.
    // Buffer growth must never increase reader length.

    const requiredEnd =
      this.baseByteOffset + this.fixedByteLength;

    if (
      currentBufferLength < requiredEnd ||
      currentViewLength < this.fixedByteLength
    ) {
      throw new BinaryReaderError(
        "INVALID_INPUT",
        \`Invalid input: backing buffer shrank below required bounds (required \${requiredEnd} bytes, actual \${currentBufferLength} bytes)\`,
        errOffset,
        {
          details: {
            expectedEndOffset: requiredEnd,
            actualBufferByteLength:
              currentBufferLength,
            expectedViewByteLength:
              this.fixedByteLength,
            actualViewByteLength:
              currentViewLength,
          },
        }
      );
    }
  }

  private ensure(
    length: number,
    errOffset: number,
    requestedLength?: number
  ): void {
    this.assertBufferIntact(errOffset);

    const available =
      this.fixedByteLength - this.offset;

    if (length > available) {
      throw new BinaryReaderError(
        "UNEXPECTED_EOF",
        \`Unexpected EOF at offset \${this.offset} (needed \${length} byte(s), available \${available})\`,
        errOffset,
        {
          requestedLength,
          details: {
            needed: length,
            available,
          },
        }
      );
    }
  }
}
