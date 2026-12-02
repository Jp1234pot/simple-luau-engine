import { analyzeInput } from "../core/pipeline";
const LUAC = new Uint8Array([4,1,1,4,109,97,105,110,1,4,0,0,0,0,0,2,1,1,0,0,3,0,1,0,0,0,1,1,0,0,0]);
export function initApp() { const g = (id: string) => document.getElementById(id) as any;
  const run = (d: any, n: string) => { const r = analyzeInput(d); g("meta-format").textContent = r.format;
    g("meta-file").textContent = n; g("meta-version").textContent = r.version ? "v" + r.version : "-";
    g("meta-confidence").textContent = Math.round(r.confidence * 100) + "%";
    g("meta-protos").textContent = g("proto-count-badge").textContent = String(r.prototypes.length);
    g("out-disasm").textContent = r.disassembly; g("out-pseudo").textContent = r.pseudocode;
    g("out-warnings").textContent = r.warnings.map((w: any) => w.message).join("\n") || "OK";
    g("proto-list").innerHTML = r.prototypes.map((p: any) => "<li>" + (p.name || "proto_" + p.id) + "</li>").join("");
    ["btn-copy-disasm","btn-copy-pseudo"].forEach(id => g(id).disabled = false); };
  g("file-input").onchange = async (e: any) => { const f = e.target.files?.[0]; if (f) run(new Uint8Array(await f.arrayBuffer()), f.name); };
  g("btn-sample-luac").onclick = () => run(LUAC, "sample.luac");
  g("btn-sample-json").onclick = async () => run(await (await fetch("/sample.json")).text(), "sample.json");
  g("btn-copy-disasm").onclick = () => navigator.clipboard?.writeText(g("out-disasm").textContent);
  g("btn-copy-pseudo").onclick = () => navigator.clipboard?.writeText(g("out-pseudo").textContent);
  g("btn-clear-diag").onclick = () => g("out-warnings").textContent = ""; }
