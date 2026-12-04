import type { OpcodeSpec } from "./types";
import { OpcodeRegistry } from "../backends/standard/decoder";

/**
 * Official Luau opcode table ordered to match Common/include/Luau/Bytecode.h (enum LuauOpcode).
 * Version-gated opcodes specify minVersion so version-specific registries only expose valid opcodes.
 */
export const OFFICIAL_LUAU_OPCODES: OpcodeSpec[] = [
  { code: 0, name: "NOP", encoding: "ABC", controlFlow: "next" },
  { code: 1, name: "BREAK", encoding: "ABC", controlFlow: "next" },
  { code: 2, name: "LOADNIL", encoding: "ABC", controlFlow: "next" },
  { code: 3, name: "LOADB", encoding: "ABC", controlFlow: "skip" },
  { code: 4, name: "LOADN", encoding: "AD", controlFlow: "next" },
  { code: 5, name: "LOADK", encoding: "AD", controlFlow: "next" },
  { code: 6, name: "MOVE", encoding: "ABC", controlFlow: "next" },
  { code: 7, name: "GETGLOBAL", encoding: "ABC", auxWords: 1, controlFlow: "next" },
  { code: 8, name: "SETGLOBAL", encoding: "ABC", auxWords: 1, controlFlow: "next" },
  { code: 9, name: "GETUPVAL", encoding: "ABC", controlFlow: "next" },
  { code: 10, name: "SETUPVAL", encoding: "ABC", controlFlow: "next" },
  { code: 11, name: "CLOSEUPVALS", encoding: "ABC", controlFlow: "next" },
  { code: 12, name: "GETIMPORT", encoding: "AD", auxWords: 1, controlFlow: "next" },
  { code: 13, name: "GETTABLE", encoding: "ABC", controlFlow: "next" },
  { code: 14, name: "SETTABLE", encoding: "ABC", controlFlow: "next" },
  { code: 15, name: "GETTABLEKS", encoding: "ABC", auxWords: 1, controlFlow: "next" },
  { code: 16, name: "SETTABLEKS", encoding: "ABC", auxWords: 1, controlFlow: "next" },
  { code: 17, name: "GETTABLEN", encoding: "ABC", controlFlow: "next" },
  { code: 18, name: "SETTABLEN", encoding: "ABC", controlFlow: "next" },
  { code: 19, name: "NEWCLOSURE", encoding: "AD", controlFlow: "next" },
  { code: 20, name: "NAMECALL", encoding: "ABC", auxWords: 1, controlFlow: "next" },
  { code: 21, name: "CALL", encoding: "ABC", controlFlow: "next" },
  { code: 22, name: "RETURN", encoding: "ABC", controlFlow: "return" },
  { code: 23, name: "JUMP", encoding: "AD", controlFlow: "jump" },
  { code: 24, name: "JUMPBACK", encoding: "AD", controlFlow: "jump" },
  { code: 25, name: "JUMPIF", encoding: "AD", controlFlow: "conditional" },
  { code: 26, name: "JUMPIFNOT", encoding: "AD", controlFlow: "conditional" },
  { code: 27, name: "JUMPIFEQ", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 28, name: "JUMPIFLE", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 29, name: "JUMPIFLT", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 30, name: "JUMPIFNOTEQ", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 31, name: "JUMPIFNOTLE", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 32, name: "JUMPIFNOTLT", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 33, name: "ADD", encoding: "ABC", controlFlow: "next" },
  { code: 34, name: "SUB", encoding: "ABC", controlFlow: "next" },
  { code: 35, name: "MUL", encoding: "ABC", controlFlow: "next" },
  { code: 36, name: "DIV", encoding: "ABC", controlFlow: "next" },
  { code: 37, name: "MOD", encoding: "ABC", controlFlow: "next" },
  { code: 38, name: "POW", encoding: "ABC", controlFlow: "next" },
  { code: 39, name: "ADDK", encoding: "ABC", controlFlow: "next" },
  { code: 40, name: "SUBK", encoding: "ABC", controlFlow: "next" },
  { code: 41, name: "MULK", encoding: "ABC", controlFlow: "next" },
  { code: 42, name: "DIVK", encoding: "ABC", controlFlow: "next" },
  { code: 43, name: "MODK", encoding: "ABC", controlFlow: "next" },
  { code: 44, name: "POWK", encoding: "ABC", controlFlow: "next" },
  { code: 45, name: "AND", encoding: "ABC", controlFlow: "next" },
  { code: 46, name: "OR", encoding: "ABC", controlFlow: "next" },
  { code: 47, name: "ANDK", encoding: "ABC", controlFlow: "next" },
  { code: 48, name: "ORK", encoding: "ABC", controlFlow: "next" },
  { code: 49, name: "CONCAT", encoding: "ABC", controlFlow: "next" },
  { code: 50, name: "NOT", encoding: "ABC", controlFlow: "next" },
  { code: 51, name: "MINUS", encoding: "ABC", controlFlow: "next" },
  { code: 52, name: "LENGTH", encoding: "ABC", controlFlow: "next" },
  { code: 53, name: "NEWTABLE", encoding: "ABC", auxWords: 1, controlFlow: "next" },
  { code: 54, name: "DUPTABLE", encoding: "AD", controlFlow: "next" },
  { code: 55, name: "SETLIST", encoding: "ABC", auxWords: 1, controlFlow: "next" },
  { code: 56, name: "FORNPREP", encoding: "AD", controlFlow: "conditional" },
  { code: 57, name: "FORNLOOP", encoding: "AD", controlFlow: "conditional" },
  { code: 58, name: "FORGLOOP", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 59, name: "FORGPREP_INEXT", encoding: "AD", controlFlow: "jump" },
  { code: 60, name: "FASTCALL3", encoding: "ABC", auxWords: 1, controlFlow: "fastcall", minVersion: 6 },
  { code: 61, name: "FORGPREP_NEXT", encoding: "AD", controlFlow: "jump" },
  { code: 62, name: "NATIVECALL", encoding: "ABC", controlFlow: "next" },
  { code: 63, name: "GETVARARGS", encoding: "ABC", controlFlow: "next" },
  { code: 64, name: "DUPCLOSURE", encoding: "AD", controlFlow: "next" },
  { code: 65, name: "PREPVARARGS", encoding: "ABC", controlFlow: "next" },
  { code: 66, name: "LOADKX", encoding: "ABC", auxWords: 1, controlFlow: "next" },
  { code: 67, name: "JUMPX", encoding: "E", controlFlow: "jump" },
  { code: 68, name: "FASTCALL", encoding: "ABC", controlFlow: "fastcall" },
  { code: 69, name: "COVERAGE", encoding: "E", controlFlow: "next" },
  { code: 70, name: "CAPTURE", encoding: "ABC", controlFlow: "next" },
  { code: 71, name: "SUBRK", encoding: "ABC", controlFlow: "next", minVersion: 5 },
  { code: 72, name: "DIVRK", encoding: "ABC", controlFlow: "next", minVersion: 5 },
  { code: 73, name: "FASTCALL1", encoding: "ABC", controlFlow: "fastcall" },
  { code: 74, name: "FASTCALL2", encoding: "ABC", auxWords: 1, controlFlow: "fastcall" },
  { code: 75, name: "FASTCALL2K", encoding: "ABC", auxWords: 1, controlFlow: "fastcall" },
  { code: 76, name: "FORGPREP", encoding: "AD", controlFlow: "jump" },
  { code: 77, name: "JUMPXEQKNIL", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 78, name: "JUMPXEQKB", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 79, name: "JUMPXEQKN", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 80, name: "JUMPXEQKS", encoding: "AD", auxWords: 1, controlFlow: "conditional" },
  { code: 81, name: "IDIV", encoding: "ABC", controlFlow: "next", minVersion: 4 },
  { code: 82, name: "IDIVK", encoding: "ABC", controlFlow: "next", minVersion: 4 }
];

export const MIN_SUPPORTED_BYTECODE_VERSION = 3;
export const MAX_SUPPORTED_BYTECODE_VERSION = 6;

export function getOpcodeRegistryForVersion(version: number): OpcodeRegistry {
  const filtered = OFFICIAL_LUAU_OPCODES.filter(
    spec => spec.minVersion === undefined || version >= spec.minVersion
  );
  return new OpcodeRegistry(filtered);
}

export function createCustomRegistry(specs: OpcodeSpec[]): OpcodeRegistry {
  return new OpcodeRegistry(specs);
}
