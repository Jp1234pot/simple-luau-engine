import type { AnalysisWarning, Instruction } from "../core/types";

export interface BasicBlock {
  id: number;
  start: number;
  end: number;
  instructions: Instruction[];
  successors: number[];
}

export interface CFGBuildResult {
  blocks: BasicBlock[];
  diagnostics: AnalysisWarning[];
  unreachableBlocks: number[];
  structurallyValid: boolean;
}

const CLOSURE_NAMES = new Set(["NEWCLOSURE", "DUPCLOSURE"]);

export function buildCFGWithDiagnostics(
  instructions: Instruction[]
): CFGBuildResult {
  const diagnostics: AnalysisWarning[] = [];
  let structurallyValid = true;

  const warn = (severity: AnalysisWarning["severity"], message: string, pc?: number) => {
    if (severity === "error") structurallyValid = false;
    const location = pc === undefined ? undefined : `PC ${pc}`;
    if (!diagnostics.some(item =>
      item.severity === severity &&
      item.message === message &&
      item.location === location
    )) diagnostics.push({ severity, message, location });
  };

  const sorted = [...instructions].sort((a, b) => a.pc - b.pc);
  const seenPCs = new Set<number>();
  const executable: Instruction[] = [];
  const captureSlots = new Set<number>();
  const closurePCs = new Set(
    sorted.filter(item => CLOSURE_NAMES.has(item.name)).map(item => item.pc)
  );
  let occupiedUntil = -1;
  let occupiedByPC: number | undefined;

  for (const instruction of sorted) {
    if (!Number.isSafeInteger(instruction.pc) || instruction.pc < 0) {
      warn("error", `Invalid executable instruction PC ${String(instruction.pc)}`);
      continue;
    }
    if (!Number.isSafeInteger(instruction.size) || instruction.size <= 0) {
      warn("error", `Invalid instruction size ${String(instruction.size)}`, instruction.pc);
      continue;
    }
    const instructionEnd = instruction.pc + instruction.size;
    if (!Number.isSafeInteger(instructionEnd)) {
      warn("error", `Instruction range end exceeds safe integer precision at PC ${instruction.pc}`, instruction.pc);
      continue;
    }
    if (!instruction.isCaptureSlot && seenPCs.has(instruction.pc)) {
      warn("error", `Duplicate executable instruction PC ${instruction.pc}`, instruction.pc);
      continue;
    }
    if (instruction.pc < occupiedUntil) {
      warn(
        "error",
        `Instruction at PC ${instruction.pc} overlaps the instruction at PC ${occupiedByPC} (occupied through PC ${occupiedUntil - 1})`,
        instruction.pc
      );
      continue;
    }

    occupiedUntil = instructionEnd;
    occupiedByPC = instruction.pc;

    if (instruction.isCaptureSlot) {
      captureSlots.add(instruction.pc);
      if (
        instruction.name === "CAPTURE" &&
        (instruction.captureOwnerPC === undefined ||
          !closurePCs.has(instruction.captureOwnerPC))
      ) {
        warn("error", `Orphan CAPTURE descriptor at PC ${instruction.pc}`, instruction.pc);
      }
      continue;
    }

    seenPCs.add(instruction.pc);
    executable.push(instruction);
  }

  const byPC = new Map<number, number>();
  executable.forEach((instruction, index) => byPC.set(instruction.pc, index));

  for (const instruction of executable) {
    if (instruction.target === undefined) continue;
    if (!Number.isSafeInteger(instruction.target) || instruction.target < 0) {
      warn("error", `Invalid control-flow target PC ${String(instruction.target)}`, instruction.pc);
      continue;
    }
    if (captureSlots.has(instruction.target)) {
      warn("error", `Control-flow target PC ${instruction.target} enters a CAPTURE slot`, instruction.pc);
    } else if (!byPC.has(instruction.target)) {
      warn("error", `Control-flow target PC ${instruction.target} is not an executable instruction boundary`, instruction.pc);
    }
  }

  if (executable.length === 0) {
    return {
      blocks: [],
      diagnostics,
      unreachableBlocks: [],
      structurallyValid
    };
  }

  const leaders = new Set<number>([executable[0].pc]);

  for (let i = 0; i < executable.length; i++) {
    const ins = executable[i];
    const next = executable[i + 1];

    if (ins.target !== undefined && byPC.has(ins.target)) {
      leaders.add(ins.target);
    }

    const endsBlock =
      ins.controlFlow === "jump" ||
      ins.controlFlow === "conditional" ||
      ins.controlFlow === "return" ||
      ins.controlFlow === "fastcall" ||
      (ins.controlFlow === "skip" && ins.target !== undefined);

    if (endsBlock && next) leaders.add(next.pc);
  }

  const orderedLeaders = [...leaders].sort((a, b) => a - b);
  const blocks: BasicBlock[] = [];

  for (let index = 0; index < orderedLeaders.length; index++) {
    const start = orderedLeaders[index];
    const startIndex = byPC.get(start);
    if (startIndex === undefined) {
      warn("error", `CFG leader PC ${start} has no executable instruction`, start);
      continue;
    }

    const nextStart = orderedLeaders[index + 1];
    const endIndex = nextStart === undefined
      ? executable.length
      : byPC.get(nextStart);

    if (endIndex === undefined || endIndex <= startIndex) {
      warn("error", `Invalid CFG block boundary at PC ${start}`, start);
      continue;
    }

    const blockInstructions = executable.slice(startIndex, endIndex);
    const last = blockInstructions[blockInstructions.length - 1];
    if (!last) {
      warn("error", `Empty CFG block at PC ${start}`, start);
      continue;
    }

    blocks.push({
      id: blocks.length,
      start,
      end: last.pc,
      instructions: blockInstructions,
      successors: []
    });
  }

  const blockByStart = new Map(blocks.map(block => [block.start, block]));

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const last = block.instructions[block.instructions.length - 1];
    const next = blocks[i + 1];

    const addTarget = () => {
      if (last.target !== undefined && blockByStart.has(last.target)) {
        block.successors.push(last.target);
      }
    };

    const addFallthrough = () => {
      if (next && !block.successors.includes(next.start)) {
        block.successors.push(next.start);
      }
    };

    switch (last.controlFlow) {
      case "jump":
        addTarget();
        break;
      case "conditional":
        addTarget();
        addFallthrough();
        break;
      case "return":
        break;
      case "skip":
        if (last.target !== undefined) addTarget();
        else addFallthrough();
        break;
      case "fastcall":
        addTarget();
        addFallthrough();
        break;
      case "next":
      default:
        addFallthrough();
        break;
    }
  }

  const reachable = new Set<number>();
  const pending = blocks.length > 0 ? [blocks[0].start] : [];

  while (pending.length > 0) {
    const start = pending.pop()!;
    if (reachable.has(start)) continue;
    reachable.add(start);
    const block = blockByStart.get(start);
    if (block) pending.push(...block.successors);
  }

  const unreachableBlocks = blocks
    .filter(block => !reachable.has(block.start))
    .map(block => block.id);

  for (const id of unreachableBlocks) {
    const block = blocks.find(item => item.id === id)!;
    warn("info", `Unreachable basic block ${id} starting at PC ${block.start}`, block.start);
  }

  return {
    blocks,
    diagnostics,
    unreachableBlocks,
    structurallyValid
  };
}

export function buildCFG(instructions: Instruction[]): BasicBlock[] {
  return buildCFGWithDiagnostics(instructions).blocks;
}
