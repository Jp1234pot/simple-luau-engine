import type { Instruction, OpcodeSpec } from "../../core/types";

export type RegisterRange =
  | { kind: "fixed"; start: number; end: number }
  | { kind: "runtime-top"; start: number }
  | { kind: "runtime-count"; start: number; count: "vararg-count" | "call-result-count" | "forgloop-result-count" };

export interface OrderedRegisterEffect {
  kind: "write" | "read" | "capture-value" | "capture-reference" | "capture-upvalue";
  range?: RegisterRange;
  sourceRegister?: number;
  destinationRegister?: number;
  captureKind?: number;
}

export interface RegisterEffects {
  reads: RegisterRange[];
  writes: RegisterRange[];
  capturedStorageReads: RegisterRange[];
  ordered?: OrderedRegisterEffect[];
  closeUpvaluesFrom?: number;
  /** May mutate currently open register-backed REF upvalues, not all locals. */
  indirectClobber: "none" | "open-ref-upvalues";
  topState:
    | "none"
    | "consume-runtime-top"
    | "produce-runtime-top"
    | "consume-and-restore-runtime-top";
  fastSuccess?: RegisterEffects;
}

const fixed = (start: number, end: number): RegisterRange => ({ kind: "fixed", start, end });
const one = (register: number): RegisterRange => fixed(register, register + 1);
const top = (start: number): RegisterRange => ({ kind: "runtime-top", start });
const count = (start: number, source: "vararg-count" | "call-result-count" | "forgloop-result-count"): RegisterRange =>
  ({ kind: "runtime-count", start, count: source });

const EMPTY: RegisterEffects = {
  reads: [], writes: [], capturedStorageReads: [], indirectClobber: "none", topState: "none"
};

function effect(
  reads: RegisterRange[] = [],
  writes: RegisterRange[] = [],
  indirectClobber: RegisterEffects["indirectClobber"] = "none",
  topState: RegisterEffects["topState"] = "none"
): RegisterEffects {
  return { reads, writes, capturedStorageReads: [], indirectClobber, topState };
}

function callEffects(call: Instruction): RegisterEffects {
  const a = call.a ?? 0;
  const b = call.b ?? 0;
  const c = call.c ?? 0;
  return effect(
    b === 0 ? [top(a)] : [fixed(a, a + b)],
    c === 0 ? [count(a, "call-result-count")] : [fixed(a, a + c - 1)],
    "open-ref-upvalues",
    b === 0 || c === 0 ? (b === 0 && c === 0 ? "consume-and-restore-runtime-top" : b === 0 ? "consume-runtime-top" : "produce-runtime-top") : "none"
  );
}

function captureEffects(instruction: Instruction, captures: readonly Instruction[]): RegisterEffects {
  const destination = instruction.a ?? 0;
  const ordered: OrderedRegisterEffect[] = [
    { kind: "write", range: one(destination), destinationRegister: destination }
  ];
  const capturedStorageReads: RegisterRange[] = [];
  for (const descriptor of captures) {
    if (
      descriptor.name !== "CAPTURE" ||
      descriptor.size !== 1 ||
      descriptor.isCaptureSlot !== true ||
      descriptor.captureOwnerPC !== instruction.pc ||
      !Number.isInteger(descriptor.a) ||
      !Number.isInteger(descriptor.b)
    ) continue;
    const kind = descriptor.a!;
    const source = descriptor.b!;
    if (kind < 0 || kind > 2 || (instruction.name === "DUPCLOSURE" && kind === 1) || source < 0) continue;
    if (kind === 0) ordered.push({ kind: "capture-value", sourceRegister: source, captureKind: kind, range: one(source) });
    else if (kind === 1) {
      ordered.push({ kind: "capture-reference", sourceRegister: source, captureKind: kind, range: one(source) });
      capturedStorageReads.push(one(source));
    } else if (kind === 2) ordered.push({ kind: "capture-upvalue", sourceRegister: source, captureKind: kind });
  }
  return {
    reads: [],
    writes: [one(destination)],
    capturedStorageReads,
    ordered,
    indirectClobber: "none",
    topState: "none"
  };
}

function fastcallEffects(instruction: Instruction, call: Instruction): RegisterEffects {
  const a = call.a ?? 0;
  const args: RegisterRange[] = [];
  switch (instruction.name) {
    case "FASTCALL": {
      const b = call.b ?? 0;
      args.push(b === 0 ? top(a + 1) : fixed(a + 1, a + b));
      break;
    }
    case "FASTCALL1":
    case "FASTCALL2K":
      args.push(one(instruction.b ?? 0));
      break;
    case "FASTCALL2":
      args.push(one(instruction.b ?? 0), one((instruction.aux[0] ?? 0) & 0xff));
      break;
    case "FASTCALL3": {
      const packed = instruction.aux[0] ?? 0;
      args.push(one(instruction.b ?? 0), one(packed & 0xff), one((packed >>> 8) & 0xff));
      break;
    }
  }
  const callEffect = callEffects(call);
  const fastSuccess: RegisterEffects = {
    ...callEffect,
    reads: args,
    writes: callEffect.writes,
    indirectClobber: callEffect.indirectClobber
  };
  // Fallback setup and the paired CALL are analyzed as ordinary CFG instructions.
  // No aggregate fallback effect is exposed because it would lose instruction order.
  return {
    ...EMPTY,
    fastSuccess,
    indirectClobber: "none",
    topState: "none"
  };
}

/**
 * Returns effects for every opcode in the engine's v3-v6 registry.
 * Dynamic operands are represented as half-open ranges; zero counts are never
 * misinterpreted as empty ranges.
 */
export function getRegisterEffects(
  instruction: Instruction,
  semanticCaptures: readonly Instruction[] = [],
  pairedCall?: Instruction
): RegisterEffects {
  const a = instruction.a ?? 0;
  const b = instruction.b ?? 0;
  const c = instruction.c ?? 0;
  const indirect: RegisterEffects["indirectClobber"] = "open-ref-upvalues";

  if (instruction.name.startsWith("FASTCALL")) {
    return pairedCall ? fastcallEffects(instruction, pairedCall) : { ...EMPTY };
  }
  if (instruction.name === "CALL") return callEffects(instruction);
  if (instruction.name === "NEWCLOSURE" || instruction.name === "DUPCLOSURE") {
    return captureEffects(instruction, semanticCaptures);
  }

  switch (instruction.name) {
    case "NOP": case "BREAK": case "COVERAGE": case "PREPVARARGS": case "CAPTURE":
    case "JUMP": case "JUMPBACK": case "JUMPX":
      return { ...EMPTY };
    case "LOADNIL": return effect([], [fixed(a, a + Math.max(1, b))]);
    case "LOADB": case "LOADN": case "LOADK": case "GETGLOBAL": case "GETIMPORT":
    case "GETUPVAL": case "NEWTABLE": case "DUPTABLE": case "LOADKX":
    case "GETVARARGS":
      return effect([], [instruction.name === "GETVARARGS" ? (b === 0 ? count(a, "vararg-count") : fixed(a, a + b - 1)) : one(a)],
        instruction.name === "GETGLOBAL" || instruction.name === "GETIMPORT" ? indirect : "none",
        instruction.name === "GETVARARGS" && b === 0 ? "produce-runtime-top" : "none");
    case "MOVE": return effect([one(b)], [one(a)]);
    case "SETGLOBAL": return effect([one(a)], [], indirect);
    case "SETUPVAL": return effect([one(a)]);
    case "CLOSEUPVALS": return { ...EMPTY, closeUpvaluesFrom: a };
    case "GETTABLE":
      return effect([one(b), one(c)], [one(a)], indirect);
    case "GETTABLEKS": case "GETTABLEN":
      return effect([one(b)], [one(a)], indirect);
    case "SETTABLE": return effect([one(a), one(b), one(c)], [], indirect);
    case "SETTABLEKS": case "SETTABLEN":
      return effect([one(a), one(b)], [], indirect);
    case "NAMECALL": return effect([one(b)], [one(a), one(a + 1)], indirect);
    case "RETURN":
      return effect([b === 0 ? top(a) : fixed(a, a + b - 1)], [], "none", b === 0 ? "consume-runtime-top" : "none");
    case "JUMPIF": case "JUMPIFNOT":
      return effect([one(a)]);
    case "JUMPIFEQ": case "JUMPIFNOTEQ": case "JUMPIFLE": case "JUMPIFLT":
    case "JUMPIFNOTLE": case "JUMPIFNOTLT":
      return effect([one(a), one(instruction.aux[0] ?? 0)], [], indirect);
    case "JUMPXEQKNIL": case "JUMPXEQKB": case "JUMPXEQKN": case "JUMPXEQKS":
      return effect([one(a)]);
    case "ADD": case "SUB": case "MUL": case "DIV": case "MOD": case "POW":
    case "AND": case "OR": case "IDIV":
      return effect([one(b), one(c)], [one(a)], indirect);
    case "ADDK": case "SUBK": case "MULK": case "DIVK": case "MODK": case "POWK":
    case "ANDK": case "ORK": case "IDIVK":
      return effect([one(b)], [one(a)], indirect);
    case "SUBRK": case "DIVRK":
      return effect([one(c)], [one(a)], indirect);
    case "CONCAT": return effect([fixed(b, c + 1)], [one(a)], indirect);
    case "NOT": case "MINUS": case "LENGTH":
      return effect([one(b)], [one(a)], instruction.name === "NOT" ? "none" : indirect);
    case "SETLIST":
      return effect([one(a), c === 0 ? top(b) : fixed(b, b + c - 1)], [], "none",
        c === 0 ? "consume-and-restore-runtime-top" : "none");
    case "FORNPREP":
      // Numeric-for preparation may coerce limit, step and index, but never writes the visible loop variable at A+3.
      return effect([fixed(a, a + 3)], [fixed(a, a + 3)], "none");
    case "FORNLOOP":
      return effect([fixed(a, a + 3)], [one(a + 2)]);
    case "FORGLOOP": {
      const variableCount = instruction.aux[0] === undefined
        ? 0
        : instruction.aux[0] & 0xff;
      const resultWrites = variableCount > 0 && variableCount <= 0xff
        ? fixed(a + 3, a + 3 + variableCount)
        : count(a + 3, "forgloop-result-count");
      return effect([fixed(a, a + 3)], [one(a + 2), resultWrites], indirect);
    }
    case "FORGPREP":
      // Generic preparation may invoke an __iter metamethod and initializes A..A+2 only.
      return effect([one(a)], [fixed(a, a + 3)], indirect);
    case "FORGPREP_INEXT": case "FORGPREP_NEXT":
      // The specialized prep fast path checks A..A+2, then writes the generator marker and iterator index.
      return effect([fixed(a, a + 3)], [one(a), one(a + 2)]);
    case "NATIVECALL":
      return { ...EMPTY, reads: [top(0)], writes: [top(0)], indirectClobber: indirect, topState: "consume-and-restore-runtime-top" };
    default:
      throw new Error(`No register-effect definition for opcode ${instruction.name} (${instruction.opcode})`);
  }
}

/** Fails closed if the v3-v6 registry gains an opcode without semantics. */
export function validateRegisterEffectCoverage(registry: readonly OpcodeSpec[]): void {
  const missing = registry.filter((spec) => !hasRegisterEffectDefinition(spec.name));
  if (missing.length > 0) {
    throw new Error(`Missing register effects: ${missing.map((item) => item.name).join(", ")}`);
  }
}

function hasRegisterEffectDefinition(name: string): boolean {
  return name.startsWith("FASTCALL") || new Set([
    "NOP","BREAK","LOADNIL","LOADB","LOADN","LOADK","MOVE","GETGLOBAL","SETGLOBAL",
    "GETUPVAL","SETUPVAL","CLOSEUPVALS","GETIMPORT","GETTABLE","SETTABLE","GETTABLEKS",
    "SETTABLEKS","GETTABLEN","SETTABLEN","NEWCLOSURE","NAMECALL","CALL","RETURN","JUMP",
    "JUMPBACK","JUMPIF","JUMPIFNOT","JUMPIFEQ","JUMPIFLE","JUMPIFLT","JUMPIFNOTEQ",
    "JUMPIFNOTLE","JUMPIFNOTLT","ADD","SUB","MUL","DIV","MOD","POW","ADDK","SUBK",
    "MULK","DIVK","MODK","POWK","AND","OR","ANDK","ORK","CONCAT","NOT","MINUS",
    "LENGTH","NEWTABLE","DUPTABLE","SETLIST","FORNPREP","FORNLOOP","FORGLOOP",
    "FORGPREP_INEXT","FORGPREP_NEXT","NATIVECALL","GETVARARGS","DUPCLOSURE",
    "PREPVARARGS","LOADKX","JUMPX","COVERAGE","CAPTURE","SUBRK","DIVRK","FORGPREP",
    "JUMPXEQKNIL","JUMPXEQKB","JUMPXEQKN","JUMPXEQKS","IDIV","IDIVK"
  ]).has(name);
}
