import type { Prototype } from "../core/types";
import type { IRExpr, IRStmt } from "./ir";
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
      if (expr.key.kind === "literal" && typeof expr.key.value === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(expr.key.value)) {
        return `${renderExpr(expr.table)}.${expr.key.value}`;
      }
      return `${renderExpr(expr.table)}[${renderExpr(expr.key)}]`;
    case "table":
      return "{}";
    case "closure":
      return `proto_${expr.protoId}`;
  }
}

function renderStmt(stmt: IRStmt): string {
  switch (stmt.kind) {
    case "assign": {
      const prefix = /^v\d+$/.test(stmt.target) ? "local " : "";
      return `${prefix}${stmt.target} = ${renderExpr(stmt.value)}`;
    }
    case "call": {
      const args: string[] = [];
      const start = stmt.isMethod ? stmt.funcReg + 2 : stmt.funcReg + 1;
      const count = stmt.argCount < 0 ? 1 : stmt.argCount;
      const actualCount = stmt.isMethod ? Math.max(0, count - 1) : count;
      for (let i = 0; i < actualCount; i++) {
        args.push(`v${start + i}`);
      }
      if (stmt.argCount < 0) args.push("...");

      const callExpr = stmt.isMethod
        ? `v${stmt.funcReg + 1}:${stmt.methodName}(${args.join(", ")})`
        : `v${stmt.funcReg}(${args.join(", ")})`;

      if (stmt.retCount === 0) {
        return callExpr;
      }
      if (stmt.retCount < 0) {
        return `local v${stmt.funcReg} = ${callExpr}`;
      }
      const rets: string[] = [];
      for (let i = 0; i < stmt.retCount; i++) {
        rets.push(`v${stmt.funcReg + i}`);
      }
      return `local ${rets.join(", ")} = ${callExpr}`;
    }
    case "return":
      return stmt.values.length > 0
        ? `return ${stmt.values.map(renderExpr).join(", ")}`
        : "return";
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

export function emitPseudocode(prototypes: Prototype[]): string {
  if (prototypes.length === 0) {
    return "-- No prototypes available for pseudocode reconstruction.";
  }

  const blocks: string[] = [];

  for (const proto of prototypes) {
    const ir = liftPrototypeToIR(proto);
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
