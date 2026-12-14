import type { BasicBlock } from "../analysis/cfg";
import type { RegisterAnalysisResult } from "../analysis/luau/register-analysis";
import type { SemanticInstruction } from "../analysis/luau/semantic-instructions";

export type Encoding = "ABC" | "AD" | "E" | "RAW";

export type ControlFlowKind = "next" | "jump" | "conditional" | "return" | "skip" | "fastcall";

export interface OpcodeSpec {
  code: number;
  name: string;
  encoding: Encoding;
  auxWords?: number;
  description?: string;
  controlFlow?: ControlFlowKind;
  minVersion?: number;
}

export interface Instruction {
  pc: number;
  word: number;
  opcode: number;
  name: string;
  encoding: Encoding;
  a?: number;
  b?: number;
  c?: number;
  d?: number;
  e?: number;
  aux: number[];
  size: number;
  controlFlow?: ControlFlowKind;
  /** Control-flow destination. For FASTCALL this is the post-CALL continuation. */
  target?: number;
  /** PC of the CALL paired with this FASTCALL instruction. */
  fastcallCallPC?: number;
  /** PC immediately following the paired CALL. */
  fastcallContinuationPC?: number;
  /** True when this raw word is a closure-owned CAPTURE descriptor. */
  isCaptureSlot?: boolean;
  /** PC of the NEWCLOSURE/DUPCLOSURE instruction that owns this descriptor. */
  captureOwnerPC?: number;
}

export interface Constant {
  index: number;
  kind: string;
  value: string | number | boolean | null;
  raw?: unknown;
}

export interface Prototype {
  id: number;
  name?: string;
  maxStackSize?: number;
  numParams?: number;
  numUpvals?: number;
  isVararg?: boolean;
  flags?: number;
  lineDefined?: number;
  instructions: Instruction[];
  constants: Constant[];
  children: Prototype[];
  childIds?: number[];
}

export interface AnalysisWarning {
  severity: "info" | "warning" | "error";
  message: string;
  location?: string;
}

export type InputCategory =
  | "standard-luau"
  | "transformed-luau"
  | "custom-vm"
  | "json-sample"
  | "unsupported";

export interface FormatClassification {
  category: InputCategory;
  formatLabel: string;
  version?: number;
  reasons: string[];
}

export interface PrototypeAnalysis {
  prototypeId: number;
  blocks: BasicBlock[];
  semanticInstructions?: SemanticInstruction[];
  registerAnalysis?: RegisterAnalysisResult;
  diagnostics: AnalysisWarning[];
}

export interface AnalysisResult {
  format: string;
  version?: number;
  prototypes: Prototype[];
  disassembly: string;
  pseudocode: string;
  warnings: AnalysisWarning[];
  confidence: number;
  /** Per-prototype CFG, semantic bundles, and fixed-point register facts. */
  prototypeAnalyses?: PrototypeAnalysis[];
}

export interface BinaryReaderLimits {
  maxBytes?: number;
  maxStringLength?: number;
  maxReadLength?: number;
  maxVarIntBytes?: number;
}

export interface ParserLimits {
  maxInputBytes: number;
  maxStringCount: number;
  maxStringLength: number;
  maxTotalStringBytes: number;
  maxProtoCount: number;
  maxInstructionsPerProto: number;
  maxTotalInstructions: number;
  maxConstantsPerProto: number;
  maxTotalConstants: number;
  maxChildProtosPerProto: number;
  maxTotalChildReferences: number;
  maxLocvarsPerProto: number;
  maxTotalDebugLocvars: number;
  maxUpvalsPerProto: number;
  maxTotalDebugUpvals: number;
  maxTypeInfoSize: number;
}

export interface AnalysisOptions {
  maxInputBytes?: number;
  maxJsonBytes?: number;
  parserLimits?: Partial<ParserLimits>;
}
