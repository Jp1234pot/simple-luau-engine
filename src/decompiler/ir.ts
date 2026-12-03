export type RegisterRange =
  | { kind: "fixed"; count: number }
  | { kind: "to-top" };

export type IRExpr =
  | { kind: "reg"; index: number }
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "global"; name: string }
  | { kind: "upval"; index: number }
  | { kind: "binop"; op: string; left: IRExpr; right: IRExpr }
  | { kind: "unop"; op: string; operand: IRExpr }
  | { kind: "index"; table: IRExpr; key: IRExpr }
  | { kind: "table"; entries: IRExpr[] }
  | { kind: "closure"; protoId: number };

export type IRStmt =
  | { kind: "assign"; pc: number; target: string; value: IRExpr }
  | {
      kind: "call";
      pc: number;
      funcReg: number;
      argumentRange: RegisterRange;
      resultRange: RegisterRange;
      isMethod: boolean;
      methodName?: string;
    }
  | {
      kind: "return";
      pc: number;
      startReg: number;
      valueRange: RegisterRange;
    }
  | {
      kind: "getvarargs";
      pc: number;
      startReg: number;
      valueRange: RegisterRange;
    }
  | { kind: "jump"; pc: number; target: number; isBackEdge: boolean }
  | { kind: "condjump"; pc: number; condition: string; target: number }
  | { kind: "comment"; pc: number; text: string };

export interface IRPrototype {
  id: number;
  name: string;
  numParams: number;
  isVararg: boolean;
  statements: IRStmt[];
}
