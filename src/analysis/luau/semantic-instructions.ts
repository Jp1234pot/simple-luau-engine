import type {
  AnalysisWarning,
  Instruction,
  Prototype
} from "../../core/types";

export type SemanticInstructionKind =
  | "instruction"
  | "closure"
  | "fastcall";

export interface RawInstructionSpan {
  start: number;
  end: number;
}

export interface SemanticInstruction {
  kind: SemanticInstructionKind;
  pc: number;
  raw: Instruction;
  /** Raw CAPTURE words consumed by NEWCLOSURE/DUPCLOSURE, in VM order. */
  captures?: readonly Instruction[];
  /** Whether the closure's complete capture sequence was validated. */
  captureValidation?: "valid" | "invalid" | "incomplete" | "unknown";
  fastcallValidation?: "valid" | "invalid" | "incomplete" | "unknown";
  /** Paired CALL and the post-CALL continuation are deliberately distinct. */
  pairedCall?: Instruction;
  fastSuccessContinuationPC?: number;
  /** Instructions executed only by the ordinary fallback path. */
  fallbackSpan?: RawInstructionSpan;
  /** Runtime-top protocol, separate from register value effects. */
  topState?: readonly TopStateEffect[];
}

export type TopStateEffect =
  | { kind: "produce-varargs"; destination: number; count: "runtime-vararg-count" }
  | { kind: "consume-top-arguments"; functionRegister: number }
  | { kind: "produce-call-results"; destination: number; count: "runtime-call-result-count" }
  | { kind: "consume-return-values"; start: number }
  | { kind: "consume-list-values-and-restore-top"; start: number };

export interface SemanticInstructionResult {
  instructions: SemanticInstruction[];
  warnings: AnalysisWarning[];
}

const FASTCALL_NAMES = new Set([
  "FASTCALL", "FASTCALL1", "FASTCALL2", "FASTCALL2K", "FASTCALL3"
]);

const CLOSURE_NAMES = new Set(["NEWCLOSURE", "DUPCLOSURE"]);

function topStateFor(instruction: Instruction): readonly TopStateEffect[] | undefined {
  switch (instruction.name) {
    case "GETVARARGS":
      return instruction.b === 0
        ? [{ kind: "produce-varargs", destination: instruction.a ?? 0, count: "runtime-vararg-count" }]
        : undefined;
    case "CALL": {
      const effects: TopStateEffect[] = [];
      if (instruction.b === 0) {
        effects.push({ kind: "consume-top-arguments", functionRegister: instruction.a ?? 0 });
      }
      if (instruction.c === 0) {
        effects.push({ kind: "produce-call-results", destination: instruction.a ?? 0, count: "runtime-call-result-count" });
      }
      return effects.length > 0 ? effects : undefined;
    }
    case "RETURN":
      return instruction.b === 0
        ? [{ kind: "consume-return-values", start: instruction.a ?? 0 }]
        : undefined;
    case "SETLIST":
      return instruction.c === 0
        ? [{ kind: "consume-list-values-and-restore-top", start: instruction.b ?? 0 }]
        : undefined;
    default:
      return undefined;
  }
}

function closureCaptureCount(
  instruction: Instruction,
  prototype: Prototype,
  prototypesById: ReadonlyMap<number, Prototype>
): number | undefined {
  if (instruction.name === "NEWCLOSURE") {
    const childId = prototype.childIds?.[instruction.d ?? -1];
    return childId === undefined ? undefined : prototypesById.get(childId)?.numUpvals;
  }

  const constant = prototype.constants[instruction.d ?? -1];
  if (!constant || constant.kind !== "closure" || typeof constant.raw !== "number") {
    return undefined;
  }
  return prototypesById.get(constant.raw)?.numUpvals;
}

/**
 * Builds a semantic view without mutating the parser's raw instruction stream.
 * Capture words remain visible in raw disassembly but are consumed here.
 */
export function buildSemanticInstructions(
  prototype: Prototype,
  prototypeGraph: readonly Prototype[]
): SemanticInstructionResult {
  const warnings: AnalysisWarning[] = [];
  const byId = new Map(prototypeGraph.map((item) => [item.id, item]));
  const raw = [...prototype.instructions].sort((a, b) => a.pc - b.pc);
  const byPC = new Map(raw.map((item) => [item.pc, item]));
  const captureSlots = new Set(
    raw.filter((item) => item.isCaptureSlot).map((item) => item.pc)
  );
  const consumed = new Set<number>();
  const output: SemanticInstruction[] = [];

  for (const instruction of raw) {
    if (instruction.isCaptureSlot || consumed.has(instruction.pc)) continue;

    if (CLOSURE_NAMES.has(instruction.name)) {
      const count = closureCaptureCount(instruction, prototype, byId);
      const captures: Instruction[] = [];
      let captureValidation: "valid" | "invalid" | "incomplete" | "unknown" =
        count === undefined ? "unknown" : "valid";

      if (count === undefined) {
        warnings.push({
          severity: "error",
          message: `Unable to resolve capture count for ${instruction.name} at PC ${instruction.pc}`,
          location: `proto_${prototype.id}:PC ${instruction.pc}`
        });
      } else {
        let cursor = instruction.pc + instruction.size;

        for (let index = 0; index < count; index++) {
          const descriptor = byPC.get(cursor);

          if (!descriptor) {
            if (captureValidation !== "invalid") {
              captureValidation = "incomplete";
            }

            warnings.push({
              severity: "error",
              message: `Missing, non-CAPTURE, or mismatched capture descriptor ${index} for ${instruction.name} at PC ${instruction.pc}`,
              location: `proto_${prototype.id}:PC ${cursor}`
            });
            break;
          }

          if (
            descriptor.name !== "CAPTURE" &&
            descriptor.isCaptureSlot !== true
          ) {
            if (captureValidation !== "invalid") {
              captureValidation = "incomplete";
            }

            warnings.push({
              severity: "error",
              message: `Missing, non-CAPTURE, or mismatched capture descriptor ${index} for ${instruction.name} at PC ${instruction.pc}`,
              location: `proto_${prototype.id}:PC ${cursor}`
            });
            break;
          }

          if (
            descriptor.name !== "CAPTURE" ||
            descriptor.size !== 1 ||
            descriptor.isCaptureSlot !== true ||
            descriptor.captureOwnerPC !== instruction.pc
          ) {
            captureValidation = "invalid";

            warnings.push({
              severity: "error",
              message: `Missing, non-CAPTURE, or mismatched capture descriptor ${index} for ${instruction.name} at PC ${instruction.pc}`,
              location: `proto_${prototype.id}:PC ${cursor}`
            });
            break;
          }

          consumed.add(descriptor.pc);

          const captureKind = descriptor.a;
          const source = descriptor.b;
          const validKind =
            Number.isInteger(captureKind) &&
            captureKind! >= 0 &&
            captureKind! <= 2;

          const validSource =
            Number.isInteger(source) &&
            source! >= 0 &&
            (captureKind === 2
              ? source! < (prototype.numUpvals ?? 0)
              : source! < (prototype.maxStackSize ?? 0));

          if (!validKind || !validSource) {
            captureValidation = "invalid";

            warnings.push({
              severity: "error",
              message: `Invalid CAPTURE kind/source at PC ${cursor}`,
              location: `proto_${prototype.id}:PC ${cursor}`
            });
          } else if (
            instruction.name === "DUPCLOSURE" &&
            captureKind === 1
          ) {
            captureValidation = "invalid";

            warnings.push({
              severity: "error",
              message: `DUPCLOSURE at PC ${instruction.pc} cannot use LCT_REF capture at PC ${cursor}`,
              location: `proto_${prototype.id}:PC ${cursor}`
            });
          } else {
            captures.push(descriptor);
          }

          cursor += descriptor.size;
        }
      }

      output.push({
        kind: "closure",
        pc: instruction.pc,
        raw: instruction,
        captures,
        captureValidation,
        topState: topStateFor(instruction)
      });

      continue;
    }

    if (FASTCALL_NAMES.has(instruction.name)) {
      const call = instruction.fastcallCallPC === undefined
        ? undefined
        : byPC.get(instruction.fastcallCallPC);

      let fastcallValidation: "valid" | "invalid" | "incomplete" | "unknown" =
        "valid";

      const diagnose = (message: string) => {
        warnings.push({
          severity: "error",
          message,
          location: `proto_${prototype.id}:PC ${instruction.pc}`
        });
      };

      if (instruction.fastcallCallPC === undefined) {
        fastcallValidation = "incomplete";
        diagnose(`Unpaired ${instruction.name} at PC ${instruction.pc}: missing encoded CALL PC`);
      } else if (!call) {
        fastcallValidation = "incomplete";
        diagnose(`Unpaired ${instruction.name} at PC ${instruction.pc}: paired CALL PC ${instruction.fastcallCallPC} is missing`);
      } else if (call.name !== "CALL") {
        fastcallValidation = "invalid";
        diagnose(`Unpaired ${instruction.name} at PC ${instruction.pc}: encoded PC ${call.pc} points to ${call.name}, not CALL`);
      }

      let fallbackStart = instruction.pc + instruction.size;
      let continuation = call ? call.pc + call.size : undefined;

      if (call && call.name === "CALL") {
        let cursor = fallbackStart;

        while (cursor < call.pc) {
          const item = byPC.get(cursor);

          if (!item) {
            fastcallValidation = "incomplete";
            diagnose(`Incomplete ${instruction.name} fallback span at PC ${cursor}`);
            break;
          }

          if (
            item.isCaptureSlot ||
            !Number.isInteger(item.size) ||
            item.size <= 0 ||
            item.name === "CALL" ||
            FASTCALL_NAMES.has(item.name) ||
            (item.controlFlow !== undefined && item.controlFlow !== "next")
          ) {
            fastcallValidation = "invalid";
            diagnose(`Invalid ${instruction.name} fallback instruction ${item.name} at PC ${item.pc}`);
            break;
          }

          cursor += item.size;
        }

        if (cursor !== call.pc && fastcallValidation === "valid") {
          fastcallValidation = "invalid";
          diagnose(`Malformed ${instruction.name} fallback span before CALL at PC ${call.pc}`);
        }

        if (call.size <= 0 || !Number.isInteger(call.size)) {
          fastcallValidation = "invalid";
          diagnose(`Invalid fallback CALL size for ${instruction.name} at PC ${call.pc}`);
        }

        const encodedContinuation =
          instruction.fastcallContinuationPC ?? instruction.target;

        if (
          encodedContinuation !== undefined &&
          encodedContinuation !== call.pc + call.size
        ) {
          fastcallValidation = "invalid";
          diagnose(`Invalid ${instruction.name} continuation at PC ${encodedContinuation}; expected PC ${call.pc + call.size}`);
        }

        continuation = encodedContinuation ?? call.pc + call.size;

        const continuationExists = raw.some(
          item => item.pc === continuation && !item.isCaptureSlot
        );

        if (!continuationExists) {
          fastcallValidation = "invalid";
          diagnose(`Invalid ${instruction.name} continuation target at PC ${continuation}`);
        }

        if (
          instruction.target !== undefined &&
          instruction.fastcallContinuationPC !== undefined &&
          instruction.target !== instruction.fastcallContinuationPC
        ) {
          fastcallValidation = "invalid";
          diagnose(`Mismatched ${instruction.name} target and continuation at PC ${instruction.pc}`);
        }
      }

      output.push({
        kind: "fastcall",
        pc: instruction.pc,
        raw: instruction,
        pairedCall: call,
        fastSuccessContinuationPC: continuation,
        fallbackSpan: call && continuation !== undefined
          ? { start: fallbackStart, end: continuation }
          : undefined,
        fastcallValidation
      });

      continue;
    }

    output.push({
      kind: "instruction",
      pc: instruction.pc,
      raw: instruction,
      topState: topStateFor(instruction)
    });
  }

  for (const descriptor of raw) {
    if (descriptor.name === "CAPTURE" && descriptor.isCaptureSlot && !consumed.has(descriptor.pc)) {
      warnings.push({
        severity: "error",
        message: `Orphan or unconsumed CAPTURE descriptor at PC ${descriptor.pc}`,
        location: `proto_${prototype.id}:PC ${descriptor.pc}`
      });
    }
  }

  // Validate every encoded transfer against executable boundaries. Capture
  // descriptors are explicitly invalid even though they retain raw PCs.
  const executablePCs = new Set(raw.filter((item) => !item.isCaptureSlot).map((item) => item.pc));
  for (const instruction of raw) {
    if (instruction.target === undefined) continue;
    if (captureSlots.has(instruction.target)) {
      warnings.push({
        severity: "error",
        message: `Control-flow target PC ${instruction.target} enters a closure capture slot`,
        location: `proto_${prototype.id}:PC ${instruction.pc}`
      });
    } else if (!executablePCs.has(instruction.target)) {
      warnings.push({
        severity: "warning",
        message: `Control-flow target PC ${instruction.target} is not an executable instruction boundary`,
        location: `proto_${prototype.id}:PC ${instruction.pc}`
      });
    }
  }

  return { instructions: output, warnings };
}
