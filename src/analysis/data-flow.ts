import type { FormatClassification, Prototype } from "../core/types";

export function computeAnalysisConfidence(
  classification: FormatClassification,
  prototypes: Prototype[],
  hasTransformationWarnings: boolean,
  suspectedVM: boolean
): number {
  if (classification.category === "unsupported" || classification.category === "custom-vm") {
    return 0.1;
  }

  const allInstructions = prototypes.flatMap((p) => p.instructions);
  if (allInstructions.length === 0) {
    return 0.2;
  }

  const unknownCount = allInstructions.filter((i) =>
    i.name.startsWith("UNKNOWN_")
  ).length;
  const knownRatio = 1 - unknownCount / allInstructions.length;

  let score = knownRatio;
  if (hasTransformationWarnings) score -= 0.15;
  if (suspectedVM) score -= 0.25;

  return Math.max(0.05, Math.min(0.99, Number(score.toFixed(2))));
}
