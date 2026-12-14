import type { SemanticInstruction } from "../analysis/luau/semantic-instructions";

export type RegisterRange =
  | { kind: "fixed"; count: number }
  | { kind: "to-top" };

export interface IRRegisterFacts {
  uses: number[];
  definitions: number[];
  liveBefore: number[];
  liveAfter: number[];
  openRefsBefore: number[];
  openRefsAfter: number[];
  reachingDefinitionsBefore: Record<number, number[]>;
  safeReuseAfter: number[];
}

export interface IRClosureCapture {
  capturePC: number;
  kind: "value" | "reference" | "upvalue" | "unknown";
  sourceRegister?: number;
  sourceUpvalue?: number;
  reachingDefinitions: number[];
  referenceOpenAfterCapture: boolean | "unknown";
}

export interface IRRegisterAnalysisSummary {
  blockLiveness: Record<number, { liveIn: number[]; liveOut: number[] }>;
  possiblyOpenRefsIn: Record<number, number[]>;
  possiblyOpenRefsOut: Record<number, number[]>;
  safeReuseAfterPC: Record<number, number[]>;
}

export interface IRStatementBase {
  pc: number;
  registerFacts?: IRRegisterFacts;
  semanticInstruction?: SemanticInstruction;
}

export type IRExpr =
  | { kind: "reg"; index: number }
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "global"; name: string }
  | { kind: "upval"; index: number }
  | { kind: "binop"; op: string; left: IRExpr; right: IRExpr }
  | { kind: "unop"; op: string; operand: IRExpr }
  | { kind: "index"; table: IRExpr; key: IRExpr }
  | { kind: "table"; entries: IRExpr[] }
  | { kind: "closure"; protoId: number; captures?: IRClosureCapture[] };

export type IRStmt =
  | (IRStatementBase & { kind: "assign"; target: string; value: IRExpr })
  | (IRStatementBase & {
      kind: "call";
      funcReg: number;
      argumentRange: RegisterRange;
      resultRange: RegisterRange;
      isMethod: boolean;
      methodName?: string;
    })
  | (IRStatementBase & {
      kind: "return";
      startReg: number;
      valueRange: RegisterRange;
    })
  | (IRStatementBase & {
      kind: "getvarargs";
      startReg: number;
      valueRange: RegisterRange;
    })
  | (IRStatementBase & { kind: "jump"; target: number; isBackEdge: boolean })
  | (IRStatementBase & { kind: "condjump"; condition: string; target: number })
  | (IRStatementBase & {
      kind: "fastcall";
      pairedCallPC?: number;
      continuationPC?: number;
      fallbackStart?: number;
      fallbackEnd?: number;
    })
  | (IRStatementBase & { kind: "comment"; text: string });

export interface IRPrototype {
  id: number;
  name: string;
  numParams: number;
  isVararg: boolean;
  statements: IRStmt[];
  registerAnalysis?: IRRegisterAnalysisSummary;
}
