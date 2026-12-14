import type {
  AnalysisWarning,
  Instruction,
  Prototype
} from "../../core/types";
import type { BasicBlock } from "../cfg";
import {
  getRegisterEffects,
  type RegisterEffects,
  type RegisterRange,
  type OrderedRegisterEffect
} from "./register-effects";
import type { SemanticInstruction } from "./semantic-instructions";

export interface RegisterUse {
  register: number;
  instructionPC: number;
  reachingDefinitions: number[];
}

export interface InstructionRegisterFacts {
  pc: number;
  uses: number[];
  definitions: number[];
  openRefsBefore: number[];
  openRefsAfter: number[];
  liveBefore: number[];
  liveAfter: number[];
  reachingDefinitionsBefore: Record<number, number[]>;
}

export interface RegisterAnalysisResult {
  blockLiveness: Record<number, { liveIn: number[]; liveOut: number[] }>;
  instructionFacts: InstructionRegisterFacts[];
  defUse: RegisterUse[];
  possiblyOpenRefsIn: Record<number, number[]>;
  possiblyOpenRefsOut: Record<number, number[]>;
  safeReuseAfterPC: Record<number, number[]>;
  diagnostics: AnalysisWarning[];
  iterations: { liveness: number; reachingDefinitions: number; openRefs: number };
}

type RegisterSet = Set<number>;
type DefinitionSet = Set<number>;
type ReachingState = Map<number, DefinitionSet>;

interface NormalizedEffects {
  reads: RegisterSet;
  writes: RegisterSet;
  ordered?: OrderedRegisterEffect[];
  closeUpvaluesFrom?: number;
  indirectClobber: RegisterEffects["indirectClobber"];
}

interface Node {
  instruction: Instruction;
  semantic?: SemanticInstruction;
  effects: NormalizedEffects;
}

const sorted = (values: Iterable<number>): number[] => [...values].sort((a, b) => a - b);
const unionInto = <T>(target: Set<T>, source: Iterable<T>): boolean => {
  let changed = false;
  for (const value of source) {
    if (!target.has(value)) {
      target.add(value);
      changed = true;
    }
  }
  return changed;
};
const cloneState = (state: ReachingState): ReachingState =>
  new Map<number, DefinitionSet>([...state].map(([register, definitions]) => [register, new Set(definitions)] as const));

const registerSetsEqual = (a: RegisterSet, b: RegisterSet): boolean => {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
};

const reachingStatesEqual = (a: ReachingState, b: ReachingState): boolean => {
  if (a.size !== b.size) return false;
  for (const [register, definitions] of a) {
    const other = b.get(register);
    if (!other || !registerSetsEqual(definitions, other)) return false;
  }
  return true;
};

function addWarning(
  diagnostics: AnalysisWarning[],
  severity: AnalysisWarning["severity"],
  message: string,
  location?: string
): void {
  if (!diagnostics.some((item) => item.severity === severity && item.message === message && item.location === location)) {
    diagnostics.push({ severity, message, location });
  }
}

function expandRange(
  range: RegisterRange,
  maxStackSize: number,
  diagnostics: AnalysisWarning[],
  location: string
): RegisterSet {
  let start = range.start;
  let end: number;
  if (!Number.isInteger(start) || start < 0 || start >= maxStackSize) {
    addWarning(diagnostics, "error", `Register range starts outside maxStackSize: ${String(start)} (limit ${maxStackSize})`, location);
    return new Set();
  }
  if (range.kind === "fixed") {
    end = range.end;
    if (!Number.isInteger(end) || end < start) {
      addWarning(diagnostics, "error", `Malformed half-open register range [${start}, ${String(end)})`, location);
      return new Set();
    }
    if (end > maxStackSize) {
      addWarning(
        diagnostics,
        "error",
        `Register range [${start}, ${end}) exceeds maxStackSize ${maxStackSize}`,
        location
      );
      return new Set();
    }
  } else {
    // Unknown runtime top/count is conservatively bounded by the prototype stack.
    end = maxStackSize;
  }
  const result = new Set<number>();
  for (let register = start; register < end; register++) result.add(register);
  return result;
}

function normalizeEffects(
  effects: RegisterEffects,
  maxStackSize: number,
  diagnostics: AnalysisWarning[],
  location: string
): NormalizedEffects {
  const reads = new Set<number>();
  const writes = new Set<number>();
  for (const range of effects.reads) unionInto(reads, expandRange(range, maxStackSize, diagnostics, location));
  for (const range of effects.writes) unionInto(writes, expandRange(range, maxStackSize, diagnostics, location));
  if (effects.closeUpvaluesFrom !== undefined &&
      (!Number.isInteger(effects.closeUpvaluesFrom) || effects.closeUpvaluesFrom < 0 || effects.closeUpvaluesFrom > maxStackSize)) {
    addWarning(diagnostics, "error", `CLOSEUPVALS threshold ${effects.closeUpvaluesFrom} is outside maxStackSize ${maxStackSize}`, location);
  }
  return {
    reads,
    writes,
    ordered: effects.ordered,
    closeUpvaluesFrom: effects.closeUpvaluesFrom,
    indirectClobber: effects.indirectClobber
  };
}

function findPrototype(root: Prototype, id: number): Prototype | undefined {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findPrototype(child, id);
    if (found) return found;
  }
  return undefined;
}

function expectedCaptureCount(instruction: Instruction, prototype: Prototype): number | undefined {
  let childId: number | undefined;
  if (instruction.name === "NEWCLOSURE") {
    childId = prototype.childIds?.[instruction.d ?? -1];
  } else if (instruction.name === "DUPCLOSURE") {
    const constant = prototype.constants[instruction.d ?? -1];
    if (constant?.kind === "closure" && typeof constant.raw === "number") childId = constant.raw;
  }
  return childId === undefined ? undefined : findPrototype(prototype, childId)?.numUpvals;
}

function instructionNodes(
  blocks: readonly BasicBlock[],
  semantic: readonly SemanticInstruction[],
  prototype: Prototype,
  diagnostics: AnalysisWarning[]
): Map<number, Node> {
  const semanticByPC = new Map<number, SemanticInstruction>();
  for (const item of semantic) {
    if (semanticByPC.has(item.pc)) {
      addWarning(diagnostics, "error", `Multiple semantic bundles claim PC ${item.pc}`, `PC ${item.pc}`);
    }
    semanticByPC.set(item.pc, item);
  }
  const nodes = new Map<number, Node>();
  const maxStack = prototype.maxStackSize ?? 0;
  for (const block of blocks) {
    for (const instruction of block.instructions) {
      if (instruction.isCaptureSlot) {
        addWarning(diagnostics, "error", "CFG contains a closure capture slot as an executable instruction", `PC ${instruction.pc}`);
        continue;
      }
      const bundle = semanticByPC.get(instruction.pc);
      if (
        ((instruction.name === "NEWCLOSURE" || instruction.name === "DUPCLOSURE") && bundle?.kind !== "closure") ||
        (instruction.name.startsWith("FASTCALL") && bundle?.kind !== "fastcall")
      ) {
        addWarning(
          diagnostics,
          "error",
          `Instruction ${instruction.name} at PC ${instruction.pc} is missing its required semantic bundle`,
          `PC ${instruction.pc}`
        );
      }
      let effects: RegisterEffects;
      if (bundle?.kind === "fastcall") {
        // The fast-success effect is transferred only along the continuation edge.
        // The fallback path is represented by its ordinary CFG instructions.
        effects = getRegisterEffects(instruction, [], bundle.fastcallValidation === "valid" ? bundle.pairedCall : undefined);
      } else if (bundle?.kind === "closure") {
        effects = getRegisterEffects(
          instruction,
          bundle.captureValidation === "valid" ? bundle.captures ?? [] : []
        );
      } else {
        effects = getRegisterEffects(instruction);
      }
      nodes.set(instruction.pc, {
        instruction,
        semantic: bundle,
        effects: normalizeEffects(effects, maxStack, diagnostics, `PC ${instruction.pc}`)
      });
    }
  }

  for (const item of semantic) {
    if (!nodes.has(item.pc)) {
      addWarning(diagnostics, "error", `Semantic bundle at PC ${item.pc} has no matching executable CFG instruction`, `PC ${item.pc}`);
    }
    if (item.raw.pc !== item.pc) {
      addWarning(diagnostics, "error", `Semantic bundle PC does not match its raw instruction PC`, `PC ${item.pc}`);
    }
    if (item.kind === "closure") {
      if (item.captureValidation !== "valid") {
        addWarning(
          diagnostics,
          "error",
          `Closure bundle at PC ${item.pc} is not semantically valid (status: ${String(item.captureValidation)})`,
          `PC ${item.pc}`
        );
      }
      const expectedCount = expectedCaptureCount(item.raw, prototype);
      if (expectedCount === undefined) {
        addWarning(diagnostics, "error", `Unable to resolve expected capture count for closure at PC ${item.pc}`, `PC ${item.pc}`);
      } else if (expectedCount !== (item.captures?.length ?? 0)) {
        addWarning(diagnostics, "error", `Closure bundle at PC ${item.pc} has ${item.captures?.length ?? 0} captures; expected ${expectedCount}`, `PC ${item.pc}`);
      }
      let expectedPC = item.raw.pc + item.raw.size;
      for (const capture of item.captures ?? []) {
        if (
          capture.name !== "CAPTURE" ||
          capture.size !== 1 ||
          capture.isCaptureSlot !== true ||
          capture.captureOwnerPC !== item.pc ||
          capture.pc !== expectedPC
        ) {
          addWarning(diagnostics, "error", `Closure bundle at PC ${item.pc} contains a non-CAPTURE, missing, displaced, or foreign descriptor`, `PC ${capture.pc}`);
        }
        const captureKind = capture.a;
        const captureSource = capture.b;
        if (
          typeof captureKind !== "number" ||
          !Number.isInteger(captureKind) ||
          typeof captureSource !== "number" ||
          !Number.isInteger(captureSource)
        ) {
          addWarning(diagnostics, "error", "Capture descriptor is missing an integer kind or source operand", `PC ${capture.pc}`);
        } else if (item.raw.name === "DUPCLOSURE" && captureKind === 1) {
          addWarning(diagnostics, "error", `DUPCLOSURE at PC ${item.pc} cannot use LCT_REF capture`, `PC ${capture.pc}`);
        } else if ((captureKind === 0 || captureKind === 1) &&
            (captureSource < 0 || captureSource >= (prototype.maxStackSize ?? 0))) {
          addWarning(diagnostics, "error", `Capture source register ${captureSource} exceeds maxStackSize`, `PC ${capture.pc}`);
        } else if (captureKind === 2 &&
                   (captureSource < 0 || captureSource >= (prototype.numUpvals ?? 0))) {
          addWarning(diagnostics, "error", `Parent upvalue index ${captureSource} exceeds the prototype upvalue count`, `PC ${capture.pc}`);
        } else if (captureKind < 0 || captureKind > 2) {
          addWarning(diagnostics, "error", `Invalid closure capture kind ${captureKind}`, `PC ${capture.pc}`);
        }
        expectedPC += capture.size;
      }
    }
    if (item.kind === "fastcall") {
      if (item.fastcallValidation !== "valid") {
        addWarning(
          diagnostics,
          "error",
          `FASTCALL bundle at PC ${item.pc} is not semantically valid (status: ${String(item.fastcallValidation)})`,
          `PC ${item.pc}`
        );
      }
      if (!item.pairedCall || item.pairedCall.name !== "CALL") {
        addWarning(diagnostics, "error", `FASTCALL bundle at PC ${item.pc} has no paired CALL`, `PC ${item.pc}`);
      }
      if (!item.fallbackSpan || item.fallbackSpan.end < item.fallbackSpan.start) {
        addWarning(diagnostics, "error", `FASTCALL bundle at PC ${item.pc} has an invalid fallback span`, `PC ${item.pc}`);
      } else if (item.pairedCall) {
        if (item.pairedCall.pc < item.fallbackSpan.start || item.pairedCall.pc >= item.fallbackSpan.end) {
          addWarning(diagnostics, "error", `Paired CALL at PC ${item.pairedCall.pc} lies outside its FASTCALL fallback span`, `PC ${item.pc}`);
        }
        if (item.fastSuccessContinuationPC !== item.pairedCall.pc + item.pairedCall.size) {
          addWarning(diagnostics, "error", `FASTCALL continuation does not follow its paired CALL`, `PC ${item.pc}`);
        }
      }
    }
  }
  return nodes;
}

function orderedInstructionTransfer(
  node: Node,
  live: RegisterSet,
  useSink?: (register: number) => void
): void {
  const { effects } = node;
  if (effects.ordered?.length) {
    for (let index = effects.ordered.length - 1; index >= 0; index--) {
      const item = effects.ordered[index];
      if (item.kind === "write" && item.destinationRegister !== undefined) {
        live.delete(item.destinationRegister);
      } else if (
        (item.kind === "capture-value" || item.kind === "capture-reference") &&
        item.sourceRegister !== undefined
      ) {
        live.add(item.sourceRegister);
        useSink?.(item.sourceRegister);
      }
    }
    return;
  }
  for (const register of effects.writes) live.delete(register);
  for (const register of effects.reads) {
    live.add(register);
    useSink?.(register);
  }
}

function applyForwardEffects(
  node: Node,
  state: ReachingState,
  openRefs: RegisterSet,
  pc: number,
  useSink?: (register: number, definitions: number[]) => void
): void {
  const effects = node.effects;
  const ordered = effects.ordered;
  if (ordered?.length) {
    for (const item of ordered) {
      if (item.kind === "write" && item.destinationRegister !== undefined) {
        state.set(item.destinationRegister, new Set([pc]));
      } else if (
        (item.kind === "capture-value" || item.kind === "capture-reference") &&
        item.sourceRegister !== undefined
      ) {
        useSink?.(item.sourceRegister, sorted(state.get(item.sourceRegister) ?? []));
        if (item.kind === "capture-reference") openRefs.add(item.sourceRegister);
      } else if (item.kind === "capture-upvalue" && item.sourceRegister !== undefined) {
        // Parent-upvalue indices are not local registers.
      }
    }
  } else {
    for (const register of effects.reads) {
      useSink?.(register, sorted(state.get(register) ?? []));
    }
    for (const register of effects.writes) state.set(register, new Set([pc]));
  }

  if (effects.closeUpvaluesFrom !== undefined) {
    for (const register of [...openRefs]) {
      if (register >= effects.closeUpvaluesFrom) openRefs.delete(register);
    }
  }
  if (effects.indirectClobber === "open-ref-upvalues") {
    for (const register of openRefs) state.set(register, new Set([pc]));
  }
}

function mergeReaching(target: ReachingState, source: ReachingState): boolean {
  let changed = false;
  for (const [register, definitions] of source) {
    let current = target.get(register);
    if (!current) {
      current = new Set();
      target.set(register, current);
    }
    changed = unionInto(current, definitions) || changed;
  }
  return changed;
}

function edgeFastEffects(
  block: BasicBlock,
  successorStart: number,
  nodes: Map<number, Node>,
  maxStack: number,
  diagnostics: AnalysisWarning[]
): NormalizedEffects | undefined {
  const last = block.instructions.at(-1);
  if (!last) return undefined;
  const node = nodes.get(last.pc);
  if (node?.semantic?.kind !== "fastcall") return undefined;
  const bundle = node.semantic;
  if (bundle.fastcallValidation !== "valid") return undefined;
  if (successorStart !== bundle.fastSuccessContinuationPC) return undefined;
  const rawEffects = getRegisterEffects(last, [], bundle.pairedCall);
  if (!rawEffects.fastSuccess) {
    addWarning(diagnostics, "error", `FASTCALL at PC ${last.pc} has no fast-success effects`, `PC ${last.pc}`);
    return undefined;
  }
  return normalizeEffects(rawEffects.fastSuccess, maxStack, diagnostics, `FASTCALL fast edge at PC ${last.pc}`);
}

function applyEdgeEffectsToLive(
  liveIn: RegisterSet,
  edge: NormalizedEffects | undefined
): RegisterSet {
  const result = new Set(liveIn);
  if (!edge) return result;
  for (const register of edge.writes) result.delete(register);
  unionInto(result, edge.reads);
  return result;
}

function applyEdgeEffectsForward(
  state: ReachingState,
  openRefs: RegisterSet,
  edge: NormalizedEffects | undefined,
  pc: number
): void {
  if (!edge) return;
  for (const register of edge.reads) {
    // Read-only edge use. Def-use records are collected in the instruction pass.
    void (state.get(register) ?? new Set());
  }
  for (const register of edge.writes) state.set(register, new Set([pc]));
  if (edge.indirectClobber === "open-ref-upvalues") {
    for (const register of openRefs) state.set(register, new Set([pc]));
  }
  if (edge.closeUpvaluesFrom !== undefined) {
    for (const register of [...openRefs]) if (register >= edge.closeUpvaluesFrom) openRefs.delete(register);
  }
}

/**
 * Fixed-point register analysis over a validated basic-block graph.
 *
 * Unknown runtime-top/runtime-count ranges are expanded conservatively to
 * maxStackSize. FASTCALL's optimized effects are applied only to its fast
 * continuation edge; fallback setup and CALL instructions remain in their
 * original CFG order.
 */
export function analyzeRegisters(
  prototype: Prototype,
  blocks: readonly BasicBlock[],
  semanticInstructions: readonly SemanticInstruction[]
): RegisterAnalysisResult {
  const diagnostics: AnalysisWarning[] = [];
  const maxStack = prototype.maxStackSize ?? 0;
  if (!Number.isInteger(maxStack) || maxStack <= 0) {
    addWarning(diagnostics, "error", `Invalid or missing prototype maxStackSize: ${String(prototype.maxStackSize)}`);
  }

  const blockByStart = new Map<number, BasicBlock>();
  const blockIds = new Set<number>();
  const executablePCs = new Set<number>();
  for (const block of blocks) {
    if (blockIds.has(block.id) || blockByStart.has(block.start)) {
      addWarning(diagnostics, "error", `Duplicate CFG block identity/start at block ${block.id}`, `PC ${block.start}`);
    }
    blockIds.add(block.id);
    blockByStart.set(block.start, block);
    if (block.instructions[0]?.pc !== block.start) {
      addWarning(diagnostics, "error", `CFG block ${block.id} start does not match its first instruction`, `PC ${block.start}`);
    }
    for (const instruction of block.instructions) {
      if (executablePCs.has(instruction.pc)) {
        addWarning(diagnostics, "error", `Instruction PC ${instruction.pc} appears in multiple CFG blocks`, `PC ${instruction.pc}`);
      }
      executablePCs.add(instruction.pc);
    }
  }
  for (const block of blocks) {
    for (let index = 1; index < block.instructions.length; index++) {
      if (block.instructions[index].pc <= block.instructions[index - 1].pc) {
        addWarning(diagnostics, "error", `CFG block ${block.id} instructions are not strictly PC-ordered`, `PC ${block.start}`);
      }
    }
    if (block.instructions.length > 0 && block.end !== block.instructions.at(-1)?.pc) {
      addWarning(diagnostics, "error", `CFG block ${block.id} end does not match its final instruction`, `PC ${block.start}`);
    }
    for (const successor of block.successors) {
      if (!blockByStart.has(successor)) {
        addWarning(diagnostics, "error", `CFG block ${block.id} references missing successor start ${successor}`, `PC ${block.start}`);
      }
    }
  }

  const nodes = instructionNodes(blocks, semanticInstructions, prototype, diagnostics);
  for (const bundle of semanticInstructions) {
    if (bundle.kind !== "fastcall") continue;
    const ownerBlock = blocks.find((block) => block.instructions.some((instruction) => instruction.pc === bundle.pc));
    if (!ownerBlock) continue;
    if (!bundle.fallbackSpan || !bundle.pairedCall) continue;
    if (bundle.fallbackSpan.start !== bundle.raw.pc + bundle.raw.size ||
        bundle.fallbackSpan.end !== bundle.fastSuccessContinuationPC ||
        bundle.fastSuccessContinuationPC !== bundle.pairedCall.pc + bundle.pairedCall.size) {
      addWarning(diagnostics, "error", `FASTCALL bundle at PC ${bundle.pc} has inconsistent fallback/continuation boundaries`, `PC ${bundle.pc}`);
    }
    if (!executablePCs.has(bundle.pairedCall.pc)) {
      addWarning(diagnostics, "error", `FASTCALL paired CALL at PC ${bundle.pairedCall.pc} is absent from the CFG`, `PC ${bundle.pc}`);
    }
    if (!ownerBlock.successors.includes(bundle.fallbackSpan.start)) {
      addWarning(diagnostics, "error", `FASTCALL at PC ${bundle.pc} is missing its fallback CFG edge`, `PC ${bundle.pc}`);
    }
    if (bundle.fastSuccessContinuationPC === undefined || !ownerBlock.successors.includes(bundle.fastSuccessContinuationPC)) {
      addWarning(diagnostics, "error", `FASTCALL at PC ${bundle.pc} is missing its fast-success CFG edge`, `PC ${bundle.pc}`);
    }
  }
  // Register facts are only trustworthy when the CFG and semantic bundles
  // have passed validation. Returning empty facts is safer than deriving
  // liveness or reuse claims from incomplete capture/FASTCALL information.
  if (diagnostics.some((item) => item.severity === "error")) {
    return {
      blockLiveness: Object.fromEntries(blocks.map((block) => [
        block.id,
        { liveIn: [], liveOut: [] }
      ])),
      instructionFacts: [],
      defUse: [],
      possiblyOpenRefsIn: Object.fromEntries(blocks.map((block) => [block.id, []])),
      possiblyOpenRefsOut: Object.fromEntries(blocks.map((block) => [block.id, []])),
      safeReuseAfterPC: {},
      diagnostics,
      iterations: { liveness: 0, reachingDefinitions: 0, openRefs: 0 }
    };
  }

  const predecessorsById = new Map<number, BasicBlock[]>();
  const successorsById = new Map<number, BasicBlock[]>();

  for (const block of blocks) {
    predecessorsById.set(block.id, []);
    successorsById.set(block.id, []);
  }

  for (const block of blocks) {
    const seenSuccessors = new Set<number>();

    for (const successorStart of block.successors) {
      const successor = blockByStart.get(successorStart);
      if (!successor || seenSuccessors.has(successor.id)) continue;

      seenSuccessors.add(successor.id);
      successorsById.get(block.id)!.push(successor);
      predecessorsById.get(successor.id)!.push(block);
    }
  }

  // Seed every block, including disconnected CFG components.
  const backwardOrder = [...blocks].reverse();
  const forwardOrder = [...blocks];

  const usableMaxStack = Number.isInteger(maxStack) && maxStack > 0 ? maxStack : 0;
  const blockUse = new Map<number, RegisterSet>();
  const blockDef = new Map<number, RegisterSet>();
  for (const block of blocks) {
    const uses = new Set<number>();
    const defs = new Set<number>();
    for (const instruction of block.instructions) {
      const node = nodes.get(instruction.pc);
      if (!node) continue;
      for (const register of node.effects.reads) if (!defs.has(register)) uses.add(register);
      if (node.effects.ordered?.length) {
        for (const item of node.effects.ordered) {
          if (item.kind === "write" && item.destinationRegister !== undefined) defs.add(item.destinationRegister);
          if ((item.kind === "capture-value" || item.kind === "capture-reference") && item.sourceRegister !== undefined && !defs.has(item.sourceRegister)) uses.add(item.sourceRegister);
        }
      } else {
        unionInto(defs, node.effects.writes);
      }
    }
    blockUse.set(block.id, uses);
    blockDef.set(block.id, defs);
  }

  const liveIn = new Map<number, RegisterSet>(blocks.map((block) => [block.id, new Set<number>()] as const));
  const liveOut = new Map<number, RegisterSet>(blocks.map((block) => [block.id, new Set<number>()] as const));
  let livenessIterations = 0;
  const livenessLimit = Math.max(
    1,
    blocks.length * (usableMaxStack + 1) * Math.max(2, blocks.length + 1) * 2
  );
  const livenessQueue = [...backwardOrder];
  const livenessQueued = new Set(livenessQueue.map((block) => block.id));
  let livenessCursor = 0;

  while (livenessCursor < livenessQueue.length && livenessIterations < livenessLimit) {
    const block = livenessQueue[livenessCursor++];
    livenessQueued.delete(block.id);
    livenessIterations++;

    const out = new Set<number>();
    for (const successor of successorsById.get(block.id) ?? []) {
      const edge = edgeFastEffects(block, successor.start, nodes, usableMaxStack, diagnostics);
      unionInto(
        out,
        applyEdgeEffectsToLive(liveIn.get(successor.id) ?? new Set(), edge)
      );
    }

    const input = new Set(blockUse.get(block.id) ?? []);
    const outMinusDef = new Set(
      [...out].filter((register) => !(blockDef.get(block.id) ?? new Set()).has(register))
    );
    unionInto(input, outMinusDef);

    const liveInChanged = !registerSetsEqual(input, liveIn.get(block.id) ?? new Set());
    const liveOutChanged = !registerSetsEqual(out, liveOut.get(block.id) ?? new Set());

    if (liveOutChanged) liveOut.set(block.id, out);
    if (liveInChanged) liveIn.set(block.id, input);

    // A predecessor's output depends on this block's live-in.
    if (liveInChanged) {
      for (const predecessor of predecessorsById.get(block.id) ?? []) {
        if (livenessQueued.has(predecessor.id)) continue;
        livenessQueued.add(predecessor.id);
        livenessQueue.push(predecessor);
      }
    }
  }

  if (livenessCursor < livenessQueue.length) {
    addWarning(diagnostics, "error", "Liveness fixed-point iteration did not converge within the conservative iteration bound");
  }


  const openIn = new Map<number, RegisterSet>(blocks.map((block) => [block.id, new Set<number>()] as const));
  const openOut = new Map<number, RegisterSet>(blocks.map((block) => [block.id, new Set()]));
  let openIterations = 0;
  const openLimit = Math.max(
    1,
    blocks.length * (usableMaxStack + 1) * Math.max(2, blocks.length + 1) * 2
  );
  const openQueue = [...forwardOrder];
  const openQueued = new Set(openQueue.map((block) => block.id));
  let openCursor = 0;

  while (openCursor < openQueue.length && openIterations < openLimit) {
    const block = openQueue[openCursor++];
    openQueued.delete(block.id);
    openIterations++;

    const incoming = new Set<number>();
    for (const predecessor of predecessorsById.get(block.id) ?? []) {
      unionInto(incoming, openOut.get(predecessor.id) ?? []);
    }

    const state = new Set(incoming);
    for (const instruction of block.instructions) {
      const node = nodes.get(instruction.pc);
      if (!node) continue;

      for (const item of node.effects.ordered ?? []) {
        if (item.kind === "capture-reference" && item.sourceRegister !== undefined) {
          state.add(item.sourceRegister);
        }
      }

      if (node.effects.closeUpvaluesFrom !== undefined) {
        for (const register of [...state]) {
          if (register >= node.effects.closeUpvaluesFrom) state.delete(register);
        }
      }
    }

    const outChanged = !registerSetsEqual(
      state,
      openOut.get(block.id) ?? new Set()
    );

    if (!registerSetsEqual(incoming, openIn.get(block.id) ?? new Set())) {
      openIn.set(block.id, incoming);
    }

    if (outChanged) {
      openOut.set(block.id, state);

      for (const successor of successorsById.get(block.id) ?? []) {
        if (openQueued.has(successor.id)) continue;
        openQueued.add(successor.id);
        openQueue.push(successor);
      }
    }
  }

  if (openCursor < openQueue.length) {
    addWarning(diagnostics, "error", "Open REF-capture fixed-point iteration did not converge");
  }


  const rdIn = new Map<number, ReachingState>(blocks.map((block) => [block.id, new Map<number, DefinitionSet>()] as const));
  const rdOut = new Map<number, ReachingState>(blocks.map((block) => [block.id, new Map<number, DefinitionSet>()] as const));
  let reachingIterations = 0;
  const totalInstructions = blocks.reduce(
    (total, block) => total + block.instructions.length,
    0
  );
  const reachingIterationLimit = Math.max(
    1,
    blocks.length *
      (usableMaxStack + totalInstructions + 1) *
      Math.max(2, blocks.length + 1) *
      2
  );
  const reachingQueue = [...forwardOrder];
  const reachingQueued = new Set(reachingQueue.map((block) => block.id));
  let reachingCursor = 0;

  while (
    reachingCursor < reachingQueue.length &&
    reachingIterations < reachingIterationLimit
  ) {
    const block = reachingQueue[reachingCursor++];
    reachingQueued.delete(block.id);
    reachingIterations++;

    const incoming: ReachingState = new Map();

    for (const predecessor of predecessorsById.get(block.id) ?? []) {
      const predecessorState = cloneState(
        rdOut.get(predecessor.id) ?? new Map()
      );
      const edge = edgeFastEffects(
        predecessor,
        block.start,
        nodes,
        usableMaxStack,
        diagnostics
      );
      const predecessorRefs = new Set(openOut.get(predecessor.id) ?? []);

      applyEdgeEffectsForward(
        predecessorState,
        predecessorRefs,
        edge,
        predecessor.instructions.at(-1)?.pc ?? predecessor.start
      );
      mergeReaching(incoming, predecessorState);
    }

    const state = cloneState(incoming);
    const refs = new Set(openIn.get(block.id) ?? []);

    for (const instruction of block.instructions) {
      const node = nodes.get(instruction.pc);
      if (node) applyForwardEffects(node, state, refs, instruction.pc);
    }

    const inChanged = !reachingStatesEqual(
      incoming,
      rdIn.get(block.id) ?? new Map()
    );
    const outChanged = !reachingStatesEqual(
      state,
      rdOut.get(block.id) ?? new Map()
    );

    if (inChanged) rdIn.set(block.id, incoming);

    if (outChanged) {
      rdOut.set(block.id, state);

      for (const successor of successorsById.get(block.id) ?? []) {
        if (reachingQueued.has(successor.id)) continue;
        reachingQueued.add(successor.id);
        reachingQueue.push(successor);
      }
    }
  }

  if (reachingCursor < reachingQueue.length) {
    addWarning(diagnostics, "error", "Reaching-definitions fixed-point iteration did not converge");
  }


  const defUse: RegisterUse[] = [];
  const facts: InstructionRegisterFacts[] = [];
  const safeReuseAfterPC: Record<number, number[]> = {};
  const allRegisters = Array.from(
    { length: usableMaxStack },
    (_, register) => register
  );

  for (const block of blocks) {
    let live = new Set(liveOut.get(block.id) ?? []);
    const liveAfterByPC = new Map<number, RegisterSet>();
    for (let index = block.instructions.length - 1; index >= 0; index--) {
      const instruction = block.instructions[index];
      const node = nodes.get(instruction.pc);
      if (!node) continue;
      liveAfterByPC.set(instruction.pc, new Set(live));
      orderedInstructionTransfer(node, live);
    }

    const reaching = cloneState(rdIn.get(block.id) ?? new Map());
    const refs = new Set(openIn.get(block.id) ?? []);
    for (const instruction of block.instructions) {
      const node = nodes.get(instruction.pc);
      if (!node) continue;
      const uses = new Set<number>();
      const use = (register: number, definitions: number[]) => {
        uses.add(register);
        defUse.push({ register, instructionPC: instruction.pc, reachingDefinitions: definitions });
      };
      const before = cloneState(reaching);
      const openBefore = new Set(refs);
      applyForwardEffects(node, reaching, refs, instruction.pc, (register, definitions) => use(register, definitions));
      if (node.semantic?.kind === "fastcall" && node.semantic.pairedCall) {
        const fast = getRegisterEffects(instruction, [], node.semantic.fastcallValidation === "valid" ? node.semantic.pairedCall : undefined).fastSuccess;
        for (const range of fast?.reads ?? []) {
          const expanded = expandRange(range, usableMaxStack, diagnostics, `FASTCALL fast edge at PC ${instruction.pc}`);
          for (const register of expanded) use(register, sorted(before.get(register) ?? []));
        }
      }
      const liveAfter = liveAfterByPC.get(instruction.pc) ?? new Set<number>();
      const liveBefore = new Set(liveAfter);
      orderedInstructionTransfer(node, liveBefore);
      const openAfter = new Set(refs);
      const definitions = new Set(node.effects.writes);
      for (const item of node.effects.ordered ?? []) {
        if (item.kind === "write" && item.destinationRegister !== undefined) definitions.add(item.destinationRegister);
      }
      if (node.semantic?.kind === "fastcall" && node.semantic.pairedCall) {
        const fastSuccess = getRegisterEffects(instruction, [], node.semantic.fastcallValidation === "valid" ? node.semantic.pairedCall : undefined).fastSuccess;
        for (const range of fastSuccess?.writes ?? []) {
          unionInto(definitions, expandRange(range, usableMaxStack, diagnostics, `FASTCALL fast edge at PC ${instruction.pc}`));
        }
        if (fastSuccess?.indirectClobber === "open-ref-upvalues") {
          unionInto(definitions, openBefore);
        }
      }
      if (node.effects.indirectClobber === "open-ref-upvalues") {
        unionInto(definitions, openBefore);
      }
      safeReuseAfterPC[instruction.pc] = allRegisters.filter(
        (register) => !liveAfter.has(register) && !openAfter.has(register)
      );
      facts.push({
        pc: instruction.pc,
        uses: sorted(uses),
        definitions: sorted(definitions),
        openRefsBefore: sorted(openBefore),
        openRefsAfter: sorted(openAfter),
        liveBefore: sorted(liveBefore),
        liveAfter: sorted(liveAfter),
        reachingDefinitionsBefore: Object.fromEntries([...before].map(([register, defs]) => [register, sorted(defs)]))
      });
    }
  }

  return {
    blockLiveness: Object.fromEntries(blocks.map((block) => [
      block.id,
      { liveIn: sorted(liveIn.get(block.id) ?? []), liveOut: sorted(liveOut.get(block.id) ?? []) }
    ])),
    instructionFacts: facts.sort((a, b) => a.pc - b.pc),
    defUse,
    possiblyOpenRefsIn: Object.fromEntries(blocks.map((block) => [block.id, sorted(openIn.get(block.id) ?? [])])),
    possiblyOpenRefsOut: Object.fromEntries(blocks.map((block) => [block.id, sorted(openOut.get(block.id) ?? [])])),
    safeReuseAfterPC,
    diagnostics,
    iterations: {
      liveness: livenessIterations,
      reachingDefinitions: reachingIterations,
      openRefs: openIterations
    }
  };
}
