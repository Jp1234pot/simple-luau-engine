import type { Constant } from "../core/types";

export interface ConstantSummary {
  total: number;
  byKind: Record<string, number>;
  strings: string[];
  imports: string[];
}

export function summarizeConstants(constants: Constant[]): ConstantSummary {
  const byKind: Record<string, number> = {};
  const strings: string[] = [];
  const imports: string[] = [];

  for (const c of constants) {
    byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
    if (c.kind === "string" && typeof c.value === "string") {
      strings.push(c.value);
    } else if (c.kind === "import" && typeof c.value === "string") {
      imports.push(c.value);
    }
  }

  return {
    total: constants.length,
    byKind,
    strings,
    imports
  };
}
