import { analyzeInput } from "../core/pipeline";
import { renderAnalysisResult } from "./renderer";
import type { AnalysisResult } from "../core/types";

let initialized = false;

function updateFilename(name: string): void {
  const element = document.getElementById("meta-file");
  if (element) element.textContent = name;
}

function showError(error: unknown, filename: string): void {
  const message =
    error instanceof Error ? error.message : String(error);

  const result: AnalysisResult = {
    format: "analysis-error",
    prototypes: [],
    disassembly: `; Analysis failed: ${message}`,
    pseudocode: `-- Analysis failed: ${message}`,
    warnings: [
      {
        severity: "error",
        message
      }
    ],
    confidence: 0
  };

  renderAnalysisResult(result);
  updateFilename(filename);
}

async function analyzeFile(file: File): Promise<void> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = analyzeInput(bytes);

    renderAnalysisResult(result);
    updateFilename(file.name);
  } catch (error) {
    showError(error, file.name);
  }
}

export function initApp(): void {
  if (initialized) return;
  initialized = true;

  const fileInput =
    document.getElementById("file-input") as HTMLInputElement | null;

  const sampleButton =
    document.getElementById("btn-sample-json");

  const luacButton =
    document.getElementById("btn-sample-luac") as HTMLButtonElement | null;

  if (fileInput) {
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];

      if (file) {
        void analyzeFile(file);
      }

      fileInput.value = "";
    });
  }

  if (sampleButton) {
    sampleButton.addEventListener("click", async () => {
      try {
        const url = new URL("../../sample.json", import.meta.url);
        const response = await fetch(url);

        if (!response.ok) {
          throw new Error(
            `Unable to load sample.json: HTTP ${response.status}`
          );
        }

        const bytes = new Uint8Array(await response.arrayBuffer());
        const result = analyzeInput(bytes);

        renderAnalysisResult(result);
        updateFilename("sample.json");
      } catch (error) {
        showError(error, "sample.json");
      }
    });
  }

  // No actual .luac fixture currently exists in the repository.
  if (luacButton) {
    luacButton.disabled = true;
    luacButton.title = "No Luau bytecode fixture is available yet.";
  }
}
