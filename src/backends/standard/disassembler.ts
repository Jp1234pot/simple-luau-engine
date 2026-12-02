import type { Constant, Instruction, Prototype } from "../../core/types";
import { buildCFG } from "../../analysis/cfg";

function formatConstantValue(c: Constant): string {
  if (c.kind === "string") {
    return JSON.stringify(c.value);
  }
  return String(c.value);
}

function formatOperands(ins: Instruction, constants: Constant[]): string {
  const parts: string[] = [];
  if (ins.encoding === "ABC") {
    parts.push(`A=${ins.a ?? 0}`, `B=${ins.b ?? 0}`, `C=${ins.c ?? 0}`);
  } else if (ins.encoding === "AD") {
    parts.push(`A=${ins.a ?? 0}`, `D=${ins.d ?? 0}`);
  } else if (ins.encoding === "E") {
    parts.push(`E=${ins.e ?? 0}`);
  } else {
    parts.push(`word=0x${ins.word.toString(16).padStart(8, "0")}`);
  }

  if (ins.aux.length > 0) {
    parts.push(
      `AUX=[${ins.aux.map((v) => `0x${v.toString(16)}`).join(", ")}]`
    );
  }

  const annotations: string[] = [];
  if (ins.target !== undefined) {
    annotations.push(`-> PC ${ins.target}`);
  }

  if (
    (ins.name === "LOADK" || ins.name === "GETIMPORT" || ins.name === "DUPTABLE") &&
    ins.d !== undefined &&
    constants[ins.d]
  ) {
    annotations.push(`; K(${ins.d}) = ${formatConstantValue(constants[ins.d])}`);
  } else if (
    (ins.name === "GETGLOBAL" ||
      ins.name === "SETGLOBAL" ||
      ins.name === "GETTABLEKS" ||
      ins.name === "SETTABLEKS" ||
      ins.name === "NAMECALL" ||
      ins.name === "LOADKX") &&
    ins.aux.length > 0
  ) {
    const kIdx = ins.aux[0];
    if (constants[kIdx]) {
      annotations.push(`; K(${kIdx}) = ${formatConstantValue(constants[kIdx])}`);
    }
  }

  const base = parts.join(" ");
  return annotations.length > 0 ? `${base}  ${annotations.join(" ")}` : base;
}

export function disassemblePrototype(proto: Prototype): string {
  const lines: string[] = [];
  const label = proto.name ?? `proto_${proto.id}`;
  lines.push(
    `; === Prototype #${proto.id}: ${label} (params=${proto.numParams ?? 0}, stack=${proto.maxStackSize ?? 0}, vararg=${Boolean(proto.isVararg)}) ===`
  );

  if (proto.constants.length > 0) {
    lines.push("; Constants:");
    for (const c of proto.constants) {
      lines.push(`;   K(${c.index}) [${c.kind}] = ${formatConstantValue(c)}`);
    }
  }

  const cfg = buildCFG(proto.instructions);
  if (cfg.length > 0) {
    lines.push(
      `; Basic Blocks: ${cfg.map((b) => `BB${b.id}[${b.start}..${b.end}]->[${b.successors.join(",")}]`).join("  ")}`
    );
  }

  lines.push("; Instructions:");
  for (const ins of proto.instructions) {
    const pcStr = String(ins.pc).padStart(4, "0");
    const hex = `0x${ins.word.toString(16).padStart(8, "0")}`;
    const name = ins.name.padEnd(15, " ");
    const ops = formatOperands(ins, proto.constants);
    lines.push(`  [${pcStr}] ${hex}  ${name} ${ops}`);
  }

  return lines.join("\n");
}

export function disassembleAll(prototypes: Prototype[]): string {
  if (prototypes.length === 0) {
    return "; No prototypes decoded.";
  }
  return prototypes.map(disassemblePrototype).join("\n\n");
}
