import { readFileSync } from "node:fs";
import { analyzeInput } from "./core/pipeline";

const filePath = process.argv[2];

if (!filePath) {
  console.error("Usage: npm run cli -- <file>");
  process.exitCode = 1;
} else {
  try {
    const bytes = new Uint8Array(readFileSync(filePath));
    const result = analyzeInput(bytes);

    console.log(`Format: ${result.format} | Confidence: ${result.confidence}`);
    console.log("\n--- DISASSEMBLY ---\n" + result.disassembly);
    console.log("\n--- PSEUDOCODE ---\n" + result.pseudocode);

    if (result.warnings.length > 0) {
      console.log("\n--- WARNINGS ---");
      for (const warning of result.warnings) {
        console.log(`[${warning.severity}] ${warning.message}`);
      }
    }
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Unknown CLI error"
    );
    process.exitCode = 1;
  }
}
