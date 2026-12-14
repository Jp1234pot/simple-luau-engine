import type { Constant, Instruction, Prototype, PrototypeAnalysis } from "../core/types";
import type { InstructionRegisterFacts } from "../analysis/luau/register-analysis";
import type { SemanticInstruction } from "../analysis/luau/semantic-instructions";
import type { IRClosureCapture, IRExpr, IRPrototype, IRRegisterFacts, IRStmt } from "./ir";

function reg(index: number): IRExpr {
  return { kind: "reg", index };
}

function constExpr(constants: Constant[], idx: number): IRExpr {
  const c = constants[idx];
  if (!c) return { kind: "literal", value: `K(${idx})` };
  if (c.kind === "import") return { kind: "global", name: String(c.value) };
  return { kind: "literal", value: c.value };
}

const BIN_OP_MAP: Record<string, string> = {
  ADD: "+",
  SUB: "-",
  MUL: "*",
  DIV: "/",
  IDIV: "//",
  MOD: "%",
  POW: "^",
  AND: "and",
  OR: "or"
};

const BIN_OPK_MAP: Record<string, string> = {
  ADDK: "+",
  SUBK: "-",
  MULK: "*",
  DIVK: "/",
  IDIVK: "//",
  MODK: "%",
  POWK: "^",
  ANDK: "and",
  ORK: "or"
};

export function liftPrototypeToIR(proto: Prototype, analysis?: PrototypeAnalysis): IRPrototype {
  const statements: IRStmt[] = [];
  const semanticByPC = new Map<number, SemanticInstruction>(
    (analysis?.semanticInstructions ?? []).map((item) => [item.pc, item] as const)
  );
  const factsByPC = new Map<number, InstructionRegisterFacts>(
    (analysis?.registerAnalysis?.instructionFacts ?? []).map((item) => [item.pc, item] as const)
  );

  const defUseByPCAndRegister = new Map<number, Map<number, readonly number[]>>();

  for (const use of analysis?.registerAnalysis?.defUse ?? []) {
    let byRegister = defUseByPCAndRegister.get(use.instructionPC);

    if (!byRegister) {
      byRegister = new Map<number, readonly number[]>();
      defUseByPCAndRegister.set(use.instructionPC, byRegister);
    }

    if (!byRegister.has(use.register)) {
      byRegister.set(use.register, use.reachingDefinitions);
    }
  }

  const closureCaptures = (pc: number): IRClosureCapture[] | undefined => {
    const semantic = semanticByPC.get(pc);
    if (semantic?.kind !== "closure" || !semantic.captures) return undefined;
    const facts = factsByPC.get(pc);
    return semantic.captures.map((capture) => {
      const captureKind = capture.a;
      const source = capture.b;
      const kind: IRClosureCapture["kind"] =
        captureKind === 0 ? "value" :
        captureKind === 1 ? "reference" :
        captureKind === 2 ? "upvalue" : "unknown";
      const isRegisterCapture = kind === "value" || kind === "reference";
      return {
        capturePC: capture.pc,
        kind,
        ...(isRegisterCapture && source !== undefined ? { sourceRegister: source } : {}),
        ...(kind === "upvalue" && source !== undefined ? { sourceUpvalue: source } : {}),
        reachingDefinitions: isRegisterCapture && source !== undefined
          ? [...(
              defUseByPCAndRegister.get(pc)?.get(source) ??
              facts?.reachingDefinitionsBefore[source] ??
              []
            )]
          : [],
        referenceOpenAfterCapture: kind === "reference" && source !== undefined
          ? (facts ? facts.openRefsAfter.includes(source) : "unknown")
          : false
      };
    });
  };
  const k = proto.constants;
  let pendingNamecall: { targetReg: number; methodName: string } | null = null;

  for (const ins of proto.instructions) {
    if (ins.isCaptureSlot) continue;

    if (pendingNamecall && ins.name !== "CALL") {
      pendingNamecall = null;
    }

    const a = ins.a ?? 0;
    const b = ins.b ?? 0;
    const c = ins.c ?? 0;
    const d = ins.d ?? 0;

    if (ins.name === "NOP" || ins.name === "PREPVARARGS" || ins.name === "COVERAGE") {
      continue;
    }

    if (ins.name === "LOADNIL") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "literal", value: null } });
    } else if (ins.name === "LOADB") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "literal", value: b !== 0 } });
    } else if (ins.name === "LOADN") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "literal", value: d } });
    } else if (ins.name === "LOADK") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: constExpr(k, d) });
    } else if (ins.name === "LOADKX") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: constExpr(k, ins.aux[0] ?? 0) });
    } else if (ins.name === "MOVE") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: reg(b) });
    } else if (ins.name === "GETGLOBAL") {
      const name = String(k[ins.aux[0] ?? 0]?.value ?? `G_${ins.aux[0] ?? 0}`);
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "global", name } });
    } else if (ins.name === "SETGLOBAL") {
      const name = String(k[ins.aux[0] ?? 0]?.value ?? `G_${ins.aux[0] ?? 0}`);
      statements.push({ kind: "assign", pc: ins.pc, target: name, value: reg(a) });
    } else if (ins.name === "GETIMPORT") {
      const name = String(k[d]?.value ?? `import_${d}`);
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "global", name } });
    } else if (ins.name === "GETUPVAL") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "upval", index: b } });
    } else if (ins.name === "SETUPVAL") {
      statements.push({ kind: "assign", pc: ins.pc, target: `upval_${b}`, value: reg(a) });
    } else if (ins.name === "GETTABLE") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "index", table: reg(b), key: reg(c) } });
    } else if (ins.name === "SETTABLE") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${b}[v${c}]`, value: reg(a) });
    } else if (ins.name === "GETTABLEKS") {
      const key = constExpr(k, ins.aux[0] ?? 0);
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "index", table: reg(b), key } });
    } else if (ins.name === "SETTABLEKS") {
      const key = String(k[ins.aux[0] ?? 0]?.value ?? `K(${ins.aux[0] ?? 0})`);
      statements.push({ kind: "assign", pc: ins.pc, target: `v${b}.${key}`, value: reg(a) });
    } else if (ins.name === "NEWTABLE" || ins.name === "DUPTABLE") {
      statements.push({ kind: "assign", pc: ins.pc, target: `v${a}`, value: { kind: "table", entries: [] } });
    } else if (ins.name === "NEWCLOSURE") {
      const child = proto.children[d];

      if (!child) {
        statements.push({
          kind: "comment",
          pc: ins.pc,
          text: `NEWCLOSURE references missing child prototype ${d}`
        });
      } else {
        const captures = closureCaptures(ins.pc);
        statements.push({
          kind: "assign",
          pc: ins.pc,
          target: `v${a}`,
          value: {
            kind: "closure",
            protoId: child.id,
            ...(captures ? { captures } : {})
          }
        });
      }
    } else if (ins.name === "DUPCLOSURE") {
      const closureConstant = k[d];

      if (
        closureConstant?.kind !== "closure" ||
        typeof closureConstant.raw !== "number"
      ) {
        statements.push({
          kind: "comment",
          pc: ins.pc,
          text: `DUPCLOSURE references invalid closure constant K(${d})`
        });
      } else {
        const captures = closureCaptures(ins.pc);
        statements.push({
          kind: "assign",
          pc: ins.pc,
          target: `v${a}`,
          value: {
            kind: "closure",
            protoId: closureConstant.raw,
            ...(captures ? { captures } : {})
          }
        });
      }
    } else if (ins.name === "NAMECALL") {
      const methodName = String(k[ins.aux[0] ?? 0]?.value ?? "method");
      pendingNamecall = { targetReg: a, methodName };
    } else if (ins.name === "CALL") {
      const isMethod = pendingNamecall !== null && pendingNamecall.targetReg === a;
      const methodName = isMethod ? pendingNamecall!.methodName : undefined;
      pendingNamecall = null;

      statements.push({
        kind: "call",
        pc: ins.pc,
        funcReg: a,
        argumentRange: b === 0
          ? { kind: "to-top" }
          : { kind: "fixed", count: b - 1 },
        resultRange: c === 0
          ? { kind: "to-top" }
          : { kind: "fixed", count: c - 1 },
        isMethod,
        methodName
      });
    } else if (ins.name === "GETVARARGS") {
      statements.push({
        kind: "getvarargs",
        pc: ins.pc,
        startReg: a,
        valueRange: b === 0
          ? { kind: "to-top" }
          : { kind: "fixed", count: b - 1 }
      });
    } else if (ins.name === "RETURN") {
      statements.push({
        kind: "return",
        pc: ins.pc,
        startReg: a,
        valueRange: b === 0
          ? { kind: "to-top" }
          : { kind: "fixed", count: b - 1 }
      });
    } else if (ins.name in BIN_OP_MAP) {
      statements.push({
        kind: "assign",
        pc: ins.pc,
        target: `v${a}`,
        value: { kind: "binop", op: BIN_OP_MAP[ins.name], left: reg(b), right: reg(c) }
      });
    } else if (ins.name in BIN_OPK_MAP) {
      statements.push({
        kind: "assign",
        pc: ins.pc,
        target: `v${a}`,
        value: { kind: "binop", op: BIN_OPK_MAP[ins.name], left: reg(b), right: constExpr(k, c) }
      });
    } else if (ins.name === "NOT" || ins.name === "MINUS" || ins.name === "LENGTH") {
      const op = ins.name === "NOT" ? "not " : ins.name === "MINUS" ? "-" : "#";
      statements.push({
        kind: "assign",
        pc: ins.pc,
        target: `v${a}`,
        value: { kind: "unop", op, operand: reg(b) }
      });
    } else if (ins.name === "JUMP" || ins.name === "JUMPBACK" || ins.name === "JUMPX") {
      statements.push({
        kind: "jump",
        pc: ins.pc,
        target: ins.target ?? ins.pc + ins.size,
        isBackEdge: ins.name === "JUMPBACK" || (ins.target !== undefined && ins.target <= ins.pc)
      });
    } else if (ins.controlFlow === "fastcall") {
      const semantic = semanticByPC.get(ins.pc);
      statements.push({
        kind: "fastcall",
        pc: ins.pc,
        ...(semantic?.kind === "fastcall" ? {
          pairedCallPC: semantic.pairedCall?.pc,
          continuationPC: semantic.fastSuccessContinuationPC,
          fallbackStart: semantic.fallbackSpan?.start,
          fallbackEnd: semantic.fallbackSpan?.end
        } : {})
      });
    } else if (ins.target !== undefined) {
      statements.push({
        kind: "condjump",
        pc: ins.pc,
        condition: `${ins.name}(v${a})`,
        target: ins.target
      });
    } else {
      statements.push({
        kind: "comment",
        pc: ins.pc,
        text: `[${ins.name}] pc=${ins.pc} (not lifted)`
      });
    }
  }

  const enrichedStatements = statements.map((statement): IRStmt => {
    const facts = factsByPC.get(statement.pc);
    const semanticInstruction = semanticByPC.get(statement.pc);
    if (!facts && !semanticInstruction) return statement;
    const registerFacts: IRRegisterFacts | undefined = facts ? {
      uses: [...facts.uses],
      definitions: [...facts.definitions],
      liveBefore: [...facts.liveBefore],
      liveAfter: [...facts.liveAfter],
      openRefsBefore: [...facts.openRefsBefore],
      openRefsAfter: [...facts.openRefsAfter],
      reachingDefinitionsBefore: Object.fromEntries(
        Object.entries(facts.reachingDefinitionsBefore).map(([register, definitions]) => [
          register,
          [...definitions]
        ])
      ),
      safeReuseAfter: [...(analysis?.registerAnalysis?.safeReuseAfterPC[statement.pc] ?? [])]
    } : undefined;
    return {
      ...statement,
      ...(registerFacts ? { registerFacts } : {}),
      ...(semanticInstruction ? { semanticInstruction } : {})
    } as IRStmt;
  });

  return {
    id: proto.id,
    name: proto.name ?? `proto_${proto.id}`,
    numParams: proto.numParams ?? 0,
    isVararg: Boolean(proto.isVararg),
    statements: enrichedStatements,
    ...(analysis?.registerAnalysis ? {
      registerAnalysis: {
        blockLiveness: analysis.registerAnalysis.blockLiveness,
        possiblyOpenRefsIn: analysis.registerAnalysis.possiblyOpenRefsIn,
        possiblyOpenRefsOut: analysis.registerAnalysis.possiblyOpenRefsOut,
        safeReuseAfterPC: analysis.registerAnalysis.safeReuseAfterPC
      }
    } : {})
  };
}
