import type {
  Instruction,
  AnalysisWarning
} from "../../core/types";

export interface PatternReport {
  patterns: string[];
  warnings: AnalysisWarning[];
}

export function analyzeTransformed(
  instructions: Instruction[]
): PatternReport {
  const patterns: string[] = [];
  const warnings: AnalysisWarning[] = [];

  const unknownCount = instructions.filter(
    ins => ins.name.startsWith("UNKNOWN_")
  ).length;

  if (unknownCount > 0) {
    warnings.push({
      severity: "warning",
      message:
        `${unknownCount} instructions have unknown opcode definitions.`
    });
  }

  const jumpCount = instructions.filter(
    ins => ins.target !== undefined
  ).length;

  if (instructions.length > 0) {
    const jumpRatio = jumpCount / instructions.length;

    if (jumpRatio > 0.45) {
      patterns.push("high-control-flow-density");
    }
  }

  const repeated = new Map<string, number>();

  for (const ins of instructions) {
    repeated.set(
      ins.name,
      (repeated.get(ins.name) ?? 0) + 1
    );
  }

  if (
    [...repeated.values()].some(count => count > 100)
  ) {
    patterns.push("repeated-instruction-patterns");
  }

  if (patterns.length === 0) {
    patterns.push("no-obvious-transformation-pattern");
  }

  return { patterns, warnings };
}
