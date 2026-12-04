import type { Instruction } from "../core/types";

export interface BasicBlock {
  id: number;
  start: number;
  end: number;
  instructions: Instruction[];
  successors: number[];
}

export function buildCFG(
  instructions: Instruction[]
): BasicBlock[] {
  if (instructions.length === 0) return [];

  const byPC = new Map(
    instructions.map((instruction, index) => [
      instruction.pc,
      index
    ])
  );

  const leaders = new Set<number>([
    instructions[0].pc
  ]);

  for (let i = 0; i < instructions.length; i++) {
    const ins = instructions[i];
    const next = instructions[i + 1];

    if (ins.target !== undefined && byPC.has(ins.target)) {
      leaders.add(ins.target);
    }

    const endsBlock =
      ins.controlFlow === "jump" ||
      ins.controlFlow === "conditional" ||
      ins.controlFlow === "return" ||
      ins.controlFlow === "fastcall" ||
      (ins.controlFlow === "skip" && ins.target !== undefined);

    if (endsBlock && next) {
      leaders.add(next.pc);
    }
  }

  const sorted = [...leaders].sort((a, b) => a - b);

  const blocks: BasicBlock[] = sorted.map((start, index) => {
    const startIndex = byPC.get(start)!;
    const nextStart = sorted[index + 1];
    const endIndex = nextStart === undefined
      ? instructions.length
      : byPC.get(nextStart)!;

    const blockInstructions =
      instructions.slice(startIndex, endIndex);

    return {
      id: index,
      start,
      end: blockInstructions.at(-1)!.pc,
      instructions: blockInstructions,
      successors: []
    };
  });

  const blockByStart = new Map(
    blocks.map(block => [block.start, block])
  );

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const last = block.instructions.at(-1)!;
    const next = blocks[i + 1];

    const addTarget = () => {
      if (
        last.target !== undefined &&
        blockByStart.has(last.target)
      ) {
        block.successors.push(last.target);
      }
    };

    const addFallthrough = () => {
      if (
        next &&
        !block.successors.includes(next.start)
      ) {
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
        if (last.target !== undefined) {
          addTarget();
        } else {
          addFallthrough();
        }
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

  return blocks;
}
