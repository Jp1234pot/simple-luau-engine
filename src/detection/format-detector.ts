import {
  MIN_SUPPORTED_BYTECODE_VERSION,
  MAX_SUPPORTED_BYTECODE_VERSION
} from "../core/registry";
import type { FormatClassification } from "../core/types";
import { detectCustomVMInRawInput } from "./vm-detector";

export const DEFAULT_MAX_JSON_BYTES = 2 * 1024 * 1024;

export function detectInputFormat(
  bytes: Uint8Array,
  maxJsonBytes = DEFAULT_MAX_JSON_BYTES
): FormatClassification {
  if (bytes.length === 0) {
    return {
      category: "unsupported",
      formatLabel: "empty-input",
      reasons: ["Input buffer is empty."]
    };
  }

  const headText = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.slice(0, Math.min(bytes.length, 512)))
    .trimStart();

  if (headText.startsWith("{") || headText.startsWith("[")) {
    if (bytes.byteLength > maxJsonBytes) {
      return {
        category: "unsupported",
        formatLabel: "oversized-json",
        reasons: [
          `JSON input (${bytes.byteLength} bytes) exceeds maximum allowed JSON size (${maxJsonBytes} bytes).`
        ]
      };
    }

    try {
      const fullText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const parsed = JSON.parse(fullText) as unknown;
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        Array.isArray((parsed as Record<string, unknown>).words)
      ) {
        const ver = (parsed as Record<string, unknown>).version;
        return {
          category: "json-sample",
          formatLabel: "json-instruction-sample",
          version: typeof ver === "number" ? ver : undefined,
          reasons: ["Detected JSON word-array test fixture."]
        };
      }
      return {
        category: "unsupported",
        formatLabel: "invalid-json-structure",
        reasons: ["JSON input must be an object containing a 'words' array."]
      };
    } catch {
      return {
        category: "unsupported",
        formatLabel: "malformed-json",
        reasons: ["Input appears to be JSON but failed syntax validation."]
      };
    }
  }

  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1b &&
    bytes[1] === 0x4c &&
    bytes[2] === 0x75 &&
    bytes[3] === 0x61
  ) {
    return {
      category: "unsupported",
      formatLabel: "standard-lua-5x",
      reasons: [
        "Detected standard Lua 5.x bytecode header (0x1B 'Lua'), not Luau bytecode."
      ]
    };
  }

  const version = bytes[0];
  const vmClues = detectCustomVMInRawInput(bytes);

  if (
    version >= MIN_SUPPORTED_BYTECODE_VERSION &&
    version <= MAX_SUPPORTED_BYTECODE_VERSION
  ) {
    if (vmClues.suspectedCustomVM) {
      return {
        category: "transformed-luau",
        formatLabel: `luau-v${version}-transformed`,
        version,
        reasons: [
          `Luau v${version} version byte present, but structural anomalies detected: ${vmClues.indicators.join(", ")}`
        ]
      };
    }

    return {
      category: "standard-luau",
      formatLabel: `luau-v${version}`,
      version,
      reasons: [`Valid Luau bytecode version header (v${version}).`]
    };
  }

  if (vmClues.suspectedCustomVM) {
    return {
      category: "custom-vm",
      formatLabel: "custom-vm-container",
      reasons: vmClues.indicators
    };
  }

  return {
    category: "unsupported",
    formatLabel: `unknown-header-0x${version.toString(16).padStart(2, "0")}`,
    reasons: [
      `Leading byte ${version} (0x${version.toString(16)}) is outside supported Luau versions ${MIN_SUPPORTED_BYTECODE_VERSION}..${MAX_SUPPORTED_BYTECODE_VERSION}.`
    ]
  };
}
