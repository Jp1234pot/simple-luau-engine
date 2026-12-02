import { analyzeInput } from "./core/pipeline";
import { initApp } from "./ui/app";

export { analyzeInput };

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initApp);
  } else {
    initApp();
  }
} else if (typeof process !== "undefined" && process.argv && process.argv[2]) {
  // Node.js CLI entry point
  import("node:fs").then((fs) => {
    const filePath = process.argv[2];
    const bytes = new Uint8Array(fs.readFileSync(filePath));
    const result = analyzeInput(bytes);
    console.log(`Format: ${result.format} | Confidence: ${result.confidence}`);
    console.log("\n--- DISASSEMBLY ---\n" + result.disassembly);
    console.log("\n--- PSEUDOCODE ---\n" + result.pseudocode);
    if (result.warnings.length > 0) {
      console.log("\n--- WARNINGS ---");
      for (const w of result.warnings) {
        console.log(`[${w.severity}] ${w.message}`);
      }
    }
  });
}1
