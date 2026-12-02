import type { Instruction } from "../../core/types";

export interface CustomVMModelSummary {
  totalWords: number;
  uniqueOpcodes: number;
  unknownRatio: number;
  topOpcodes: Array<{ opcode: number; count: number }>;
  note: string;
}

export function summarizeCustomVMInstructions(
  instructions: Instruction[]
): CustomVMModelSummary {
  const counts = new Map<number, number>();
  let unknownCount = 0;

  for (const ins of instructions) {
    counts.set(ins.opcode, (counts.get(ins.opcode) ?? 0) + 1);
    if (ins.name.startsWith("UNKNOWN_")) {
      unknownCount++;
    }
  }

  const topOpcodes = [...counts.entries()]
    .map(([opcode, count]) => ({ opcode, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  return {
    totalWords: instructions.length,
    uniqueOpcodes: counts.size,
    unknownRatio: instructions.length > 0 ? unknownCount / instructions.length : 0,
    topOpcodes,
    note: "Static opcode histogram only; custom VM semantics are not executed or guessed."
  };
}
