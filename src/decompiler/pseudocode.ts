import type { Prototype, PrototypeAnalysis } from "../core/types";
import type { IRExpr, IRStmt, RegisterRange } from "./ir";
import { liftPrototypeToIR } from "./lifter";

function renderExpr(expr: IRExpr): string {
  switch (expr.kind) {
    case "reg":
      return `v${expr.index}`;
    case "literal":
      if (expr.value === null) return "nil";
      if (typeof expr.value === "string") return JSON.stringify(expr.value);
      return String(expr.value);
    case "global":
      return expr.name;
    case "upval":
      return `upval_${expr.index}`;
    case "binop":
      return `(${renderExpr(expr.left)} ${expr.op} ${renderExpr(expr.right)})`;
    case "unop":
      return `${expr.op}${renderExpr(expr.operand)}`;
    case "index":
      if (
        expr.key.kind === "literal" &&
        typeof expr.key.value === "string" &&
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(expr.key.value)
      ) {
        return `${renderExpr(expr.table)}.${expr.key.value}`;
      }
      return `${renderExpr(expr.table)}[${renderExpr(expr.key)}]`;
    case "table":
      return "{}";
    case "closure":
      return `proto_${expr.protoId}`;
  }
}

function renderRange(startReg: number, range: RegisterRange): string {
  if (range.kind === "to-top") {
    return `v${startReg}..top`;
  }

  if (range.count === 0) {
    return "none";
  }

  if (range.count === 1) {
    return `v${startReg}`;
  }

  return `v${startReg}..v${startReg + range.count - 1}`;
}

function renderStmt(stmt: IRStmt): string {
  switch (stmt.kind) {
    case "assign": {
      const prefix = /^v\d+$/.test(stmt.target) ? "local " : "";
      return `${prefix}${stmt.target} = ${renderExpr(stmt.value)}`;
    }

    case "call": {
      const argsStart = stmt.funcReg + (stmt.isMethod ? 2 : 1);

      if (stmt.argumentRange.kind === "to-top") {
        return `CALL v${stmt.funcReg}, args=${renderRange(argsStart, stmt.argumentRange)}, results=${renderRange(stmt.funcReg, stmt.resultRange)}`;
      }

      const totalArgs = stmt.argumentRange.count;
      const actualArgs = stmt.isMethod
        ? Math.max(0, totalArgs - 1)
        : totalArgs;

      const args: string[] = [];
      for (let i = 0; i < actualArgs; i++) {
        args.push(`v${argsStart + i}`);
      }

      const callExpr = stmt.isMethod
        ? `v${stmt.funcReg + 1}:${stmt.methodName ?? "method"}(${args.join(", ")})`
        : `v${stmt.funcReg}(${args.join(", ")})`;

      if (stmt.resultRange.kind === "to-top") {
        return `CALL v${stmt.funcReg}, args=${renderRange(argsStart, stmt.argumentRange)}, results=${renderRange(stmt.funcReg, stmt.resultRange)}`;
      }

      if (stmt.resultRange.count === 0) {
        return callExpr;
      }

      const results: string[] = [];
      for (let i = 0; i < stmt.resultRange.count; i++) {
        results.push(`v${stmt.funcReg + i}`);
      }

      return `local ${results.join(", ")} = ${callExpr}`;
    }

    case "getvarargs":
      return `GETVARARGS ${renderRange(stmt.startReg, stmt.valueRange)}`;

    case "return":
      if (stmt.valueRange.kind === "to-top") {
        return `RETURN ${renderRange(stmt.startReg, stmt.valueRange)}`;
      }

      if (stmt.valueRange.count === 0) {
        return "return";
      }

      if (stmt.valueRange.count === 1) {
        return `return v${stmt.startReg}`;
      }

      return `return ${Array.from(
        { length: stmt.valueRange.count },
        (_, i) => `v${stmt.startReg + i}`
      ).join(", ")}`;

    case "fastcall":
      return `-- FASTCALL optimized path -> PC ${stmt.continuationPC ?? "?"}; fallback CALL at PC ${stmt.pairedCallPC ?? "?"}`;

    case "jump":
      return stmt.isBackEdge
        ? `-- loop jumpback -> PC ${stmt.target}`
        : `-- goto PC ${stmt.target}`;

    case "condjump":
      return `-- if ${stmt.condition} then goto PC ${stmt.target}`;

    case "comment":
      return `-- ${stmt.text}`;
  }
}

export function emitPseudocode(
  prototypes: Prototype[],
  analyses: readonly PrototypeAnalysis[] = []
): string {
  if (prototypes.length === 0) {
    return "-- No prototypes available for pseudocode reconstruction.";
  }

  const blocks: string[] = [];

  const analysisByPrototype = new Map(analyses.map((item) => [item.prototypeId, item] as const));

  for (const proto of prototypes) {
    const ir = liftPrototypeToIR(proto, analysisByPrototype.get(proto.id));
    const params: string[] = [];

    for (let i = 0; i < ir.numParams; i++) {
      params.push(`v${i}`);
    }

    if (ir.isVararg) params.push("...");

    const lines: string[] = [];
    lines.push(`local function ${ir.name}(${params.join(", ")})`);

    for (const stmt of ir.statements) {
      lines.push(`  ${renderStmt(stmt)}`);
    }

    lines.push("end");
    blocks.push(lines.join("\n"));
  }

  return blocks.join("\n\n");
}
