import type {
  AnalysisOptions,
  AnalysisResult,
  AnalysisWarning,
  PrototypeAnalysis,
  OpcodeSpec,
  Prototype
} from "./types";
import {
  DEFAULT_MAX_INPUT_BYTES,
  validatePositiveLimit
} from "./binary-reader";
import { createCustomRegistry } from "./registry";
import {
  DEFAULT_MAX_JSON_BYTES,
  detectInputFormat
} from "../detection/format-detector";
import { decodeWords, validateJumpTargets } from "../backends/standard/decoder";
import {
  DEFAULT_PARSER_LIMITS,
  parseLuauBytecode,
  resolveAndValidateParserLimits
} from "../backends/standard/parser";
import { disassembleAll } from "../backends/standard/disassembler";
import { analyzeTransformed } from "../backends/transformed/pattern-analyzer";
import { analyzeControlFlowAnomalies } from "../backends/transformed/control-flow";
import { analyzeVMStructure } from "../backends/virtualized/structure-analyzer";
import { summarizeCustomVMInstructions } from "../backends/virtualized/instruction-model";
import { buildCFGWithDiagnostics } from "../analysis/cfg";
import { buildSemanticInstructions } from "../analysis/luau/semantic-instructions";
import { analyzeRegisters } from "../analysis/luau/register-analysis";
import { computeAnalysisConfidence } from "../analysis/confidence";
import { emitPseudocode } from "../decompiler/pseudocode";

interface JsonSamplePayload {
  version?: number;
  opcodes?: OpcodeSpec[];
  words: number[];
}

function validateJsonPayload(
  raw: unknown,
  maxWords: number
): JsonSamplePayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid input: JSON sample must be a plain object");
  }

  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.words)) {
    throw new Error("Invalid input: JSON sample must contain a 'words' array");
  }

  if (obj.words.length > maxWords) {
    throw new Error(
      `Resource exhaustion: JSON 'words' array length (${obj.words.length}) exceeds limit (${maxWords})`
    );
  }

  if (obj.opcodes !== undefined && !Array.isArray(obj.opcodes)) {
    throw new Error("Invalid input: JSON 'opcodes' field must be an array when provided");
  }

  return obj as unknown as JsonSamplePayload;
}

function appendUniqueWarnings(
  target: AnalysisWarning[],
  additions: readonly AnalysisWarning[]
): void {
  for (const item of additions) {
    if (!target.some((existing) =>
      existing.severity === item.severity &&
      existing.message === item.message &&
      existing.location === item.location
    )) target.push(item);
  }
}

function makeOversizedResult(message: string): AnalysisResult {
  return {
    format: "oversized-input",
    prototypes: [],
    disassembly: `; Rejected: ${message}`,
    pseudocode: `-- Rejected: ${message}`,
    warnings: [{ severity: "error", message }],
    confidence: 0
  };
}

export function analyzeInput(
  input: Uint8Array | string,
  options: AnalysisOptions = {}
): AnalysisResult {
  if (options !== undefined && (typeof options !== "object" || options === null || Array.isArray(options))) {
    throw new Error("Invalid configuration: options must be a plain object");
  }

  const maxInputBytes = validatePositiveLimit(
    options.maxInputBytes !== undefined
      ? options.maxInputBytes
      : DEFAULT_MAX_INPUT_BYTES,
    "options.maxInputBytes"
  );

  const maxJsonBytes = validatePositiveLimit(
    options.maxJsonBytes !== undefined
      ? options.maxJsonBytes
      : DEFAULT_MAX_JSON_BYTES,
    "options.maxJsonBytes"
  );

  if (maxJsonBytes > maxInputBytes) {
    throw new Error(
      `Invalid configuration: options.maxJsonBytes (${maxJsonBytes}) cannot exceed options.maxInputBytes (${maxInputBytes})`
    );
  }

  const resolvedParserLimits = resolveAndValidateParserLimits({
    maxInputBytes,
    ...options.parserLimits
  });

  // SEC-012: Pre-allocation check on string inputs before UTF-8 encoding.
  // Every UTF-16 code unit produces at least 1 UTF-8 byte, so input.length > maxInputBytes
  // guarantees the encoded byte length will exceed maxInputBytes.
  let bytes: Uint8Array;
  if (typeof input === "string") {
    if (input.length > maxInputBytes) {
      return makeOversizedResult(
        `Resource exhaustion: string input (${input.length} UTF-16 code units) exceeds configured limit (${maxInputBytes} bytes).`
      );
    }
    bytes = new TextEncoder().encode(input);
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else {
    throw new Error("Invalid input: expected Uint8Array or string");
  }

  // Authoritative byte-length check (catches multibyte Unicode strings where code units <= limit < UTF-8 bytes)
  if (bytes.byteLength > maxInputBytes) {
    return makeOversizedResult(
      `Resource exhaustion: input size (${bytes.byteLength} bytes) exceeds configured limit (${maxInputBytes} bytes).`
    );
  }

  const classification = detectInputFormat(bytes, maxJsonBytes);
  const warnings: AnalysisWarning[] = [];

  if (
    classification.category === "unsupported" ||
    classification.category === "custom-vm"
  ) {
    for (const reason of classification.reasons) {
      warnings.push({
        severity: classification.category === "custom-vm" ? "warning" : "error",
        message: reason
      });
    }

    return {
      format: classification.formatLabel,
      version: classification.version,
      prototypes: [],
      disassembly: `; Static analysis halted: ${classification.formatLabel}\n; ${classification.reasons.join("\n; ")}`,
      pseudocode: `-- Unsupported or custom-VM format (${classification.formatLabel}); static engine will not execute or guess unknown instructions.`,
      warnings,
      confidence: computeAnalysisConfidence(
        classification,
        [],
        false,
        classification.category === "custom-vm"
      )
    };
  }

  if (classification.category === "json-sample") {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const rawJson = JSON.parse(text) as unknown;
      const maxWords =
        options.parserLimits?.maxInstructionsPerProto ??
        DEFAULT_PARSER_LIMITS.maxInstructionsPerProto;
      const payload = validateJsonPayload(rawJson, maxWords);

      const registry = createCustomRegistry(payload.opcodes ?? []);
      const instructions = decodeWords(payload.words, registry);
      warnings.push(
        ...validateJumpTargets(instructions, payload.words.length, "sample_main")
      );

      const proto: Prototype = {
        id: 0,
        name: "sample_main",
        maxStackSize: 16,
        numParams: 0,
        isVararg: false,
        instructions,
        constants: [],
        children: []
      };

      const patternReport = analyzeTransformed(instructions);
      const vmReport = analyzeVMStructure(instructions);
      warnings.push(...patternReport.warnings);

      return {
        format: classification.formatLabel,
        version: payload.version,
        prototypes: [proto],
        disassembly: disassembleAll([proto]),
        pseudocode: emitPseudocode([proto]),
        warnings,
        confidence: computeAnalysisConfidence(
          classification,
          [proto],
          patternReport.warnings.length > 0,
          vmReport.possibleVirtualMachine
        )
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push({ severity: "error", message: msg });
      return {
        format: classification.formatLabel,
        prototypes: [],
        disassembly: `; JSON sample error: ${msg}`,
        pseudocode: `-- Failed to analyze JSON sample: ${msg}`,
        warnings,
        confidence: 0.05
      };
    }
  }

  try {
    const parsed = parseLuauBytecode(bytes, resolvedParserLimits);
    warnings.push(...parsed.warnings);

    let hasTransformWarnings = classification.category === "transformed-luau";
    let suspectedVM = false;
    const prototypeAnalyses: PrototypeAnalysis[] = [];

    for (const proto of parsed.prototypes) {
      const patternReport = analyzeTransformed(proto.instructions);
      const cfgResult = buildCFGWithDiagnostics(proto.instructions);
      const cfg = cfgResult.blocks;
      const cfAnomalies = analyzeControlFlowAnomalies(cfg);
      const vmReport = analyzeVMStructure(proto.instructions);

      appendUniqueWarnings(warnings, patternReport.warnings);
      let semanticInstructions: ReturnType<typeof buildSemanticInstructions>["instructions"] | undefined;
      let semanticWarnings: AnalysisWarning[] = [];
      try {
        const semantic = buildSemanticInstructions(proto, parsed.prototypes);
        semanticInstructions = semantic.instructions;
        semanticWarnings = [...semantic.warnings];
        const registerAnalysis = cfgResult.structurallyValid
          ? analyzeRegisters(proto, cfg, semantic.instructions)
          : undefined;
        const diagnostics = [
          ...cfgResult.diagnostics,
          ...semantic.warnings,
          ...(registerAnalysis?.diagnostics ?? [])
        ];
        appendUniqueWarnings(warnings, diagnostics);
        prototypeAnalyses.push({
          prototypeId: proto.id,
          blocks: cfg,
          semanticInstructions: semantic.instructions,
          ...(registerAnalysis ? { registerAnalysis } : {}),
          diagnostics
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const diagnostics: AnalysisWarning[] = [
          ...cfgResult.diagnostics,
          ...semanticWarnings,
          {
          severity: "error",
          message: `Luau semantic/register analysis failed: ${message}`,
          location: proto.name ?? `proto_${proto.id}`
          }
        ];
        appendUniqueWarnings(warnings, diagnostics);
        prototypeAnalyses.push({
          prototypeId: proto.id,
          blocks: cfg,
          ...(semanticInstructions ? { semanticInstructions } : {}),
          diagnostics
        });
      }
      if (cfAnomalies.unreachableBlocks.length > 0) {
        hasTransformWarnings = true;
        warnings.push({
          severity: "info",
          message: `${cfAnomalies.unreachableBlocks.length} unreachable basic block(s) detected`,
          location: proto.name ?? `proto_${proto.id}`
        });
      }
      if (vmReport.possibleVirtualMachine) {
        suspectedVM = true;
        const vmSummary = summarizeCustomVMInstructions(proto.instructions);
        warnings.push({
          severity: "warning",
          message: `Possible custom VM structure (${vmReport.indicators.join(", ")}); unique opcodes=${vmSummary.uniqueOpcodes}`,
          location: proto.name ?? `proto_${proto.id}`
        });
      }
    }

    return {
      format: classification.formatLabel,
      version: parsed.version,
      prototypes: parsed.prototypes,
      disassembly: disassembleAll(parsed.prototypes),
      pseudocode: emitPseudocode(parsed.prototypes, prototypeAnalyses),
      warnings,
      prototypeAnalyses,
      confidence: computeAnalysisConfidence(
        classification,
        parsed.prototypes,
        hasTransformWarnings,
        suspectedVM
      )
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push({ severity: "error", message: msg });
    return {
      format: classification.formatLabel,
      version: classification.version,
      prototypes: [],
      disassembly: `; Parse error: ${msg}`,
      pseudocode: `-- Failed to parse bytecode: ${msg}`,
      warnings,
      confidence: 0.05
    };
  }
}
