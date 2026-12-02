import type { AnalysisResult } from "../core/types";

export function renderAnalysisResult(result: AnalysisResult): void {
  const formatEl = document.getElementById("meta-format");
  const versionEl = document.getElementById("meta-version");
  const protosEl = document.getElementById("meta-protos");
  const confEl = document.getElementById("meta-confidence");
  const disasmEl = document.getElementById("out-disasm");
  const pseudoEl = document.getElementById("out-pseudo");
  const warnEl = document.getElementById("out-warnings");

  if (formatEl) formatEl.textContent = result.format;
  if (versionEl) versionEl.textContent = result.version !== undefined ? `v${result.version}` : "—";
  if (protosEl) protosEl.textContent = String(result.prototypes.length);
  if (confEl) confEl.textContent = `${Math.round(result.confidence * 100)}%`;
  if (disasmEl) disasmEl.textContent = result.disassembly;
  if (pseudoEl) pseudoEl.textContent = result.pseudocode;

  if (warnEl) {
    if (result.warnings.length === 0) {
      warnEl.textContent = "No warnings or structural anomalies detected.";
    } else {
      warnEl.innerHTML = "";
      for (const w of result.warnings) {
        const div = document.createElement("div");
        div.className = `warning-item sev-${w.severity}`;
        const loc = w.location ? `[${w.location}] ` : "";
        div.textContent = `[${w.severity.toUpperCase()}] ${loc}${w.message}`;
        warnEl.appendChild(div);
      }
    }
  }
}
