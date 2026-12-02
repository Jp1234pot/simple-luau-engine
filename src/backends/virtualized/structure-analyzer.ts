export interface VMReport {
  possibleVirtualMachine: boolean;
  indicators: string[];
  confidence: number;
  note: string;
}

export function analyzeVMStructure(
  instructions: {
    name: string;
    a?: number;
    b?: number;
    c?: number;
  }[]
): VMReport {
  const indicators: string[] = [];

  const names = instructions.map(x => x.name);

  const dispatchLike = names.filter(name =>
    /DISPATCH|HANDLER|VM_LOOP|OPCODE_FETCH/i.test(name)
  ).length;

  const indirectBranches = names.filter(name =>
    /JUMP|BRANCH|SWITCH|DISPATCH/i.test(name)
  ).length;

  if (dispatchLike > 0) {
    indicators.push("dispatch-related instruction labels");
  }

  if (
    instructions.length > 20 &&
    indirectBranches / instructions.length > 0.3
  ) {
    indicators.push("high branch density");
  }

  const possible = indicators.length >= 2;

  return {
    possibleVirtualMachine: possible,
    indicators,
    confidence: possible ? 0.55 : 0.15,
    note:
      "Heuristic result only. A custom VM cannot be confirmed " +
      "from instruction names alone."
  };
}
