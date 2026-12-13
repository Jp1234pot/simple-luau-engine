import type { Instruction, OpcodeSpec, Prototype } from "../../core/types";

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
  fallback?: RegisterEffects;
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
    const kind = descriptor.a ?? 0;
    const source = descriptor.b ?? 0;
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

function fastcallEffects(instruction: Instruction, call: Instruction, fallbackInstructions: readonly Instruction[]): RegisterEffects {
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
      args.push(one(instruction.b ?? 0), one(call.aux[0] ?? 0));
      break;
    case "FASTCALL3": {
      const packed = instruction.aux[0] ?? 0;
      args.push(one(instruction.b ?? 0), one(packed & 0xff), one((packed >>> 8) & 0xff));
      break;
    }
  }
  const callEffect = callEffects(call);
  const fallbackParts = [...fallbackInstructions.map((item) => getRegisterEffects(item, { id: -1, instructions: [], constants: [], children: [] })), callEffect];
  const ordinary: RegisterEffects = {
    reads: fallbackParts.flatMap((item) => item.reads),
    writes: fallbackParts.flatMap((item) => item.writes),
    capturedStorageReads: fallbackParts.flatMap((item) => item.capturedStorageReads),
    indirectClobber: fallbackParts.some((item) => item.indirectClobber === "open-ref-upvalues") ? "open-ref-upvalues" : "none",
    topState: fallbackParts.some((item) => item.topState === "consume-and-restore-runtime-top") ? "consume-and-restore-runtime-top" : callEffect.topState
  };
  const fastSuccess: RegisterEffects = {
    ...ordinary,
    reads: args,
    writes: ordinary.writes,
    indirectClobber: "open-ref-upvalues"
  };
  return {
    ...EMPTY,
    fastSuccess,
    fallback: ordinary,
    indirectClobber: "none",
    topState: ordinary.topState
  };
}

/**
 * Returns effects for every opcode in the engine's v3-v6 registry.
 * Dynamic operands are represented as half-open ranges; zero counts are never
 * misinterpreted as empty ranges.
 */
export function getRegisterEffects(
  instruction: Instruction,
  prototype: Prototype,
  semanticCaptures: readonly Instruction[] = [],
  pairedCall?: Instruction,
  fallbackSpanInstructions: readonly Instruction[] = []
): RegisterEffects {
  const a = instruction.a ?? 0;
  const b = instruction.b ?? 0;
  const c = instruction.c ?? 0;
  const indirect: RegisterEffects["indirectClobber"] = "open-ref-upvalues";

  if (instruction.name.startsWith("FASTCALL")) {
    return pairedCall ? fastcallEffects(instruction, pairedCall, fallbackSpanInstructions) : { ...EMPTY };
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
    case "GETTABLE": case "GETTABLEKS": case "GETTABLEN":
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
      return effect([fixed(a, a + 3)], [fixed(a, a + 3)], "none");
    case "FORNLOOP":
      return effect([fixed(a, a + 3)], [one(a + 2)]);
    case "FORGLOOP":
      return effect([fixed(a, a + 3)], [one(a + 2), count(a + 3, "forgloop-result-count")], indirect);
    case "FORGPREP":
      return effect([one(a)], [fixed(a, a + 3)], indirect);
    case "FORGPREP_INEXT": case "FORGPREP_NEXT":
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
