import { analyzeInput } from "./core/pipeline";
import { initApp } from "./ui/app";

export { analyzeInput };

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initApp);
  } else {
    initApp();
  }
}
